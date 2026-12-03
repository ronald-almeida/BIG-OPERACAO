import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';

export async function migrate(sql) {
  await sql.query('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const directory = new URL('../migrations/postgres/', import.meta.url);
  for (const filename of (await readdir(directory)).filter(name => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort()) {
  const version = filename.slice(0,-4), source = await readFile(new URL(filename,directory),'utf8');
  const checksum = createHash('sha256').update(source).digest('hex');
  // Advisory transaction lock + conditional migration make simultaneous deploys safe.
  await sql.transaction([
    sql.query('SELECT pg_advisory_xact_lock(214061104)'),
    sql.query(`DO $migration$ BEGIN
      IF EXISTS (SELECT 1 FROM schema_migrations WHERE version='${version}' AND checksum<>'${checksum}') THEN
        RAISE EXCEPTION 'Migration checksum mismatch';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version='${version}') THEN
        ${source}
        INSERT INTO schema_migrations(version,checksum) VALUES('${version}','${checksum}');
      END IF;
    END; $migration$`),
  ]);
  console.log('Migration PostgreSQL '+version+' conferida e aplicada.');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error('Configure DATABASE_URL no ambiente.');
  await migrate(neon(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL));
}
