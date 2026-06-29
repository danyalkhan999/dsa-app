import { buildApp } from './app';
import { config } from './config';
import { pool } from './db/pool';

const app = buildApp();

async function start(): Promise<void> {
  try {
    // Verify database connection on startup
    const result = await pool.query<{ now: Date }>('SELECT now()');
    app.log.info(`Database connection OK. Current database time: ${result.rows[0].now}`);

    await app.listen({ port: config.port, host: '0.0.0.0' });
  } catch (err) {
    app.log.error(err);
    await pool.end();
    process.exit(1);
  }
}

// Graceful shutdown handling
const shutdown = async () => {
  app.log.info('Shutting down server...');
  try {
    await app.close();
    await pool.end();
    app.log.info('Shutdown complete.');
    process.exit(0);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start();
