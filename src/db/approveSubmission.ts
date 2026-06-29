import { PoolClient } from 'pg';
import { pool } from './pool';


export class SubmissionAlreadyProcessedError extends Error {
  constructor() {
    super('This submission has already been processed by another reviewer.');
    this.name = 'SubmissionAlreadyProcessedError';
  }
}

export class ReviewerNotAuthorizedError extends Error {
  constructor() {
    super('Reviewer is not authorized to approve submissions in this challenge.');
    this.name = 'ReviewerNotAuthorizedError';
  }
}

type ApprovedSubmissionResult = {
  submissionId: string;
  challengeId: string;
  authorId: string;
  reviewerId: string;
  localSolvedDate: string;
  totalSolved: number;
  currentStreak: number;
  longestStreak: number;
};

/**
 * Approves one pending submission exactly once.
 *
 * Risk #2 mitigation: the first statement after BEGIN is a SELECT ... FOR UPDATE
 * against the pending submission row. Under PostgreSQL READ COMMITTED behavior,
 * concurrent reviewers trying to approve the same submission serialize on this
 * row. Once the first transaction commits and changes the status, the waiting
 * transaction rechecks the WHERE clause, sees no PENDING_REVIEW row, and returns
 * zero rows. We convert that path into a domain-specific error.
 *
 * Risk #1 mitigation: streak math is derived from submissions.created_at
 * converted to the submitter's own IANA timezone. The review execution time,
 * application server timezone, and database session timezone do not participate
 * in the calendar-day calculation.
 */
export async function approveSubmission(
  submissionId: string,
  reviewerId: string,
  feedback: string,
): Promise<ApprovedSubmissionResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    /**
     * IMPORTANT: This is intentionally the first query inside the transaction.
     * Do not insert authorization checks, SET LOCAL statements, or reads before
     * it unless you also revisit the concurrency guarantee.
     */
    const lockedSubmission = await client.query<{
      id: string;
      challenge_id: string;
      user_id: string;
      created_at: Date;
    }>(
      `
        SELECT id, challenge_id, user_id, created_at
        FROM submissions
        WHERE id = $1
          AND status = 'PENDING_REVIEW'
        FOR UPDATE
      `,
      [submissionId],
    );

    if (lockedSubmission.rowCount === 0) {
      throw new SubmissionAlreadyProcessedError();
    }

    const submission = lockedSubmission.rows[0];

    /**
     * Keep the authorization check inside the transaction but after the lock.
     * This preserves the required lock-first ordering and avoids leaking whether
     * a pending submission exists before the contention guard runs.
     */
    const reviewerMembership = await client.query(
      `
        SELECT 1
        FROM challenge_members
        WHERE challenge_id = $1
          AND user_id = $2
          AND role IN ('ADMIN', 'REVIEWER')
        LIMIT 1
      `,
      [submission.challenge_id, reviewerId],
    );

    if (reviewerMembership.rowCount === 0) {
      throw new ReviewerNotAuthorizedError();
    }

    /**
     * Atomically update member stats using a single UPDATE statement.
     *
     * The CTE computes local_solved_date from submissions.created_at using the
     * submitter's stored timezone. In PostgreSQL, timestamptz AT TIME ZONE zone
     * returns a local timestamp without time zone; casting to date then gives the
     * submitter's local calendar date for the original submission event.
     *
     * Streak rules:
     * - same local date as last_solved_date: keep current_streak
     * - next local date after last_solved_date: increment current_streak
     * - otherwise: reset/init current_streak to 1
     */
    const memberStats = await client.query<{
      local_solved_date: string;
      total_solved: number;
      current_streak: number;
      longest_streak: number;
    }>(
      `
        WITH solved_context AS (
          SELECT
            cm.id AS member_id,
            ((s.created_at AT TIME ZONE u.timezone)::date) AS local_solved_date,
            CASE
              WHEN cm.last_solved_date = ((s.created_at AT TIME ZONE u.timezone)::date)
                THEN cm.current_streak
              WHEN cm.last_solved_date + 1 = ((s.created_at AT TIME ZONE u.timezone)::date)
                THEN cm.current_streak + 1
              ELSE 1
            END AS next_current_streak
          FROM challenge_members cm
          JOIN users u
            ON u.id = cm.user_id
          JOIN submissions s
            ON s.id = $1
          WHERE cm.challenge_id = s.challenge_id
            AND cm.user_id = s.user_id
        )
        UPDATE challenge_members cm
        SET
          total_solved = cm.total_solved + 1,
          current_streak = solved_context.next_current_streak,
          longest_streak = GREATEST(cm.longest_streak, solved_context.next_current_streak),
          last_solved_date = solved_context.local_solved_date,
          updated_at = now()
        FROM solved_context
        WHERE cm.id = solved_context.member_id
        RETURNING
          solved_context.local_solved_date::text,
          cm.total_solved,
          cm.current_streak,
          cm.longest_streak
      `,
      [submission.id],
    );

    if (memberStats.rowCount === 0) {
      throw new Error('Submission author is not a member of this challenge.');
    }

    await client.query(
      `
        UPDATE submissions
        SET
          status = 'ACCEPTED',
          reviewed_by = $2,
          reviewed_at = now(),
          review_feedback = $3,
          updated_at = now()
        WHERE id = $1
      `,
      [submission.id, reviewerId, feedback],
    );

    await createApprovalNotification(client, {
      userId: submission.user_id,
      challengeId: submission.challenge_id,
      submissionId: submission.id,
    });

    await client.query('COMMIT');

    const stats = memberStats.rows[0];
    return {
      submissionId: submission.id,
      challengeId: submission.challenge_id,
      authorId: submission.user_id,
      reviewerId,
      localSolvedDate: stats.local_solved_date,
      totalSolved: stats.total_solved,
      currentStreak: stats.current_streak,
      longestStreak: stats.longest_streak,
    };
  } catch (error) {
    await rollbackQuietly(client);
    throw error;
  } finally {
    client.release();
  }
}

async function createApprovalNotification(
  client: PoolClient,
  input: {
    userId: string;
    challengeId: string;
    submissionId: string;
  },
): Promise<void> {
  await client.query(
    `
      INSERT INTO notifications (
        user_id,
        challenge_id,
        submission_id,
        type,
        message
      )
      VALUES (
        $1,
        $2,
        $3,
        'SUBMISSION_ACCEPTED',
        'Your solution was accepted.'
      )
    `,
    [input.userId, input.challengeId, input.submissionId],
  );
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    /**
     * Preserve the original business/database error. A rollback failure usually
     * means the connection is already broken and should not hide the root cause.
     */
  }
}

