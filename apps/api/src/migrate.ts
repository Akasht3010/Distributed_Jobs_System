import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { closePool, getPool } from '@djs/database';

const pool = getPool();
const migrationsDirectory = process.env.MIGRATIONS_DIR ?? resolve(process.cwd(), 'migrations');

async function migrate(): Promise<void> {
  const client = await pool.connect();
  try {
    const tableState = await client.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.schema_migrations')::text AS table_name"
    );
    const hadMigrationTable = tableState.rows[0]?.table_name !== null;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const applied = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
    const completed = new Set(applied.rows.map((row) => row.name));
    if (!hadMigrationTable && completed.size === 0) {
      const existingSchema = await client.query<{ jobs_table: string | null }>(
        "SELECT to_regclass('public.jobs')::text AS jobs_table"
      );
      if (existingSchema.rows[0]?.jobs_table) {
        await client.query(
          "INSERT INTO schema_migrations (name) VALUES ('001_initial_schema.sql') ON CONFLICT DO NOTHING"
        );
        completed.add('001_initial_schema.sql');
      }
    }

    const files = (await readdir(migrationsDirectory))
      .filter((name) => /^\d+_[a-z0-9_]+\.sql$/i.test(name))
      .sort();

    for (const name of files) {
      if (completed.has(name)) continue;
      const sql = await readFile(resolve(migrationsDirectory, name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
        console.info(JSON.stringify({ level: 'info', message: 'Migration applied', name }));
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    client.release();
  }
}

try {
  await migrate();
} catch (error) {
  console.error(JSON.stringify({ level: 'error', message: 'Database migration failed', error: String(error) }));
  process.exitCode = 1;
} finally {
  await closePool();
}
