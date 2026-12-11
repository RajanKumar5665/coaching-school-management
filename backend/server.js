import app from './app.js';
import { env } from './src/config/env.js';
import { connectDatabase, disconnectDatabase } from './src/database/pool.js';
import { logger } from './src/shared/logger/logger.js';

await connectDatabase();

const server = app.listen(env.PORT, () => {
  logger.info('Backend server started', { port: env.PORT, env: env.NODE_ENV });
});

const shutdown = async (signal) => {
  logger.info('Graceful shutdown initiated', { signal });
  server.close(async () => {
    await disconnectDatabase();
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
