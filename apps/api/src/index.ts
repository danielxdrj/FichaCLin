import { buildApp } from './server.js';
import { config } from './config.js';
import { dbRoleProblems, getPool, setPoolErrorLogger } from './db/pool.js';
import { startJobs } from './services/jobs.js';
import { secretBoxProblem } from './services/secret-box.js';

const app = await buildApp({ logger: true });

// Conexão derrubada pelo banco não derruba a API: fica registrada e o pool abre outra.
setPoolErrorLogger((err, where) => app.log.error({ err: err.message }, `conexão ${where} com o banco caiu`));

// Chave para cifrar o segredo do 2FA (obrigatória em produção).
const keyProblem = secretBoxProblem();
if (keyProblem) {
  app.log.fatal(keyProblem);
  process.exit(1);
}

// REQ-26: a API nunca deve rodar com um papel que ignore o RLS.
const problems = await dbRoleProblems();
if (problems.length) {
  const msg = `Papel do banco inseguro para a API: ${problems.join('; ')}. Use DATABASE_URL com o papel fichaclin_app.`;
  if (config.isProd) {
    app.log.fatal(msg);
    process.exit(1);
  }
  app.log.warn(msg);
}

// REQ-08: expurgo dos registros de acesso com mais de 6 meses (a cada 6 horas).
async function purge() {
  try {
    const { rows } = await getPool().query<{ n: number }>('SELECT purge_access_log() AS n');
    if (rows[0].n) app.log.info(`access_log: ${rows[0].n} registros expurgados`);
  } catch (err) {
    app.log.error({ err: (err as Error).message }, 'falha no expurgo do access_log');
  }
}
await purge();
setInterval(purge, 6 * 3600_000).unref();

// Rotinas periódicas (fim do período de teste etc.).
startJobs(app.log);

await app.listen({ port: config.port, host: '0.0.0.0' });
