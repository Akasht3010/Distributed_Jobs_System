import fp from 'fastify-plugin';
import { getPool } from '@djs/database';
import type { FastifyPluginAsync } from 'fastify';

const postgresPlugin: FastifyPluginAsync = async (app) => {
  const pool = getPool();
  app.decorate('pg', pool);
  app.addHook('onClose', async () => pool.end());
};

export default fp(postgresPlugin, { name: 'postgres' });
