import Fastify from 'fastify';
import postgresPlugin from './plugins/postgres.js';
import { registerHealthRoutes } from './modules/health/routes.js';
import { registerJobRoutes } from './modules/jobs/routes.js';
import { startOutboxPublisher } from './modules/jobs/outbox-publisher.js';
import { env } from '@djs/config';

export async function buildApp() {
  const app = Fastify({ logger: { level: env.LOG_LEVEL, redact: ['req.headers.authorization'] } });
  await app.register(postgresPlugin);
  await app.register(registerHealthRoutes);
  await app.register(registerJobRoutes);
  const stopPublisher = await startOutboxPublisher(app.pg, app.log);
  app.addHook('onClose', stopPublisher);
  return app;
}
