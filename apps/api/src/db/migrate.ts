import pg from 'pg';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ownerConfig } from '../config.js';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Chave do lock consultivo: impede duas execuções simultâneas (ex.: dois jobs de deploy). */
const MIGRATION_LOCK = 7_310_221_026;

/** Checksum independente de fim de linha (o repositório roda em Windows e em Linux). */
function checksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

/** Aplica as migrações com o papel dono e garante o papel da aplicação (ADR-001). */
export async function migrate(ownerUrl = ownerConfig.databaseUrl, appPassword = ownerConfig.appDbPassword): Promise<string[]> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    // Papel da aplicação: sem SUPERUSER e sem BYPASSRLS (REQ-26).
    const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'fichaclin_app'");
    const pwd = client.escapeLiteral(appPassword);
    if (exists.rowCount === 0) {
      await client.query(`CREATE ROLE fichaclin_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${pwd}`);
    } else {
      await client.query(`ALTER ROLE fichaclin_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${pwd}`);
    }
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    await client.query('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text');
    const done = new Map(
      (await client.query<{ name: string; checksum: string | null }>('SELECT name, checksum FROM schema_migrations')).rows.map(
        (r) => [r.name, r.checksum],
      ),
    );
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const sum = checksum(sql);
      if (done.has(file)) {
        const recorded = done.get(file);
        // Migração aplicada não pode mudar: o banco já reflete a versão antiga.
        if (recorded && recorded !== sum) {
          throw new Error(`A migração ${file} foi alterada depois de aplicada. Crie uma nova migração em vez de editar esta.`);
        }
        if (!recorded) await client.query('UPDATE schema_migrations SET checksum = $2 WHERE name = $1', [file, sum]);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [file, sum]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Falha na migração ${file}: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => {});
    await client.end();
  }
  return applied;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  migrate()
    .then((applied) => {
      console.log(applied.length ? `Migrações aplicadas: ${applied.join(', ')}` : 'Banco já está atualizado.');
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
