-- Private Peer-Reviewed DSA Platform
-- PostgreSQL setup script
--
-- This schema is intentionally explicit about constraints and indexes because
-- the approval path depends on database-enforced uniqueness, row-level locking,
-- and efficient scoped lookups.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'room_role') THEN
    CREATE TYPE room_role AS ENUM ('ADMIN', 'REVIEWER', 'MEMBER');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'submission_status') THEN
    CREATE TYPE submission_status AS ENUM (
      'SUBMITTED',
      'PENDING_REVIEW',
      'ACCEPTED',
      'REJECTED'
    );
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,

  -- IANA timezone, for example: 'Asia/Kolkata', 'America/New_York'.
  -- The approval transaction uses this to convert submission.created_at into
  -- the member's local calendar date. Defaulting to UTC is safer than relying
  -- on the database or application server timezone.
  timezone TEXT NOT NULL DEFAULT 'UTC',

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS challenges (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  description TEXT,
  is_private BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS challenge_members (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  challenge_id UUID NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role room_role NOT NULL DEFAULT 'MEMBER',

  total_solved INTEGER NOT NULL DEFAULT 0 CHECK (total_solved >= 0),
  current_streak INTEGER NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
  longest_streak INTEGER NOT NULL DEFAULT 0 CHECK (longest_streak >= 0),

  -- Local calendar date for the member's timezone, not UTC date.
  -- This is updated only from the submission's creation timestamp after review.
  last_solved_date DATE,

  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT challenge_members_unique_member UNIQUE (challenge_id, user_id)
);

CREATE TABLE IF NOT EXISTS submissions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  challenge_id UUID NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  status submission_status NOT NULL DEFAULT 'SUBMITTED',
  language TEXT NOT NULL,
  source_code TEXT NOT NULL,
  notes TEXT,

  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_feedback TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge_id UUID REFERENCES challenges(id) ON DELETE CASCADE,
  submission_id UUID REFERENCES submissions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shared_links (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  challenge_id UUID NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  role room_role NOT NULL DEFAULT 'MEMBER',
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 1. Scoped user-room lookups: permission checks, room membership checks,
-- and fetching a member row before showing room-specific data.
CREATE INDEX IF NOT EXISTS idx_challenge_members_challenge_user
  ON challenge_members (challenge_id, user_id);

-- 2. Room leaderboard optimization: supports ORDER BY total_solved DESC,
-- current_streak DESC for a single challenge.
CREATE INDEX IF NOT EXISTS idx_challenge_members_leaderboard
  ON challenge_members (challenge_id, total_solved DESC, current_streak DESC);

-- 3. Pending submission queue lookups: partial index keeps the review queue
-- small and hot even when historical accepted/rejected submissions grow large.
CREATE INDEX IF NOT EXISTS idx_submissions_pending_queue
  ON submissions (challenge_id, status)
  WHERE status = 'PENDING_REVIEW';

CREATE INDEX IF NOT EXISTS idx_submissions_user_challenge_created
  ON submissions (user_id, challenge_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread_created
  ON notifications (user_id, is_read, created_at DESC);

