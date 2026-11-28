/**
 * Gera um link de redefinição de senha para o SUPORTE entregar ao próprio usuário por um canal verificado
 * (ex.: telefone do consultório já cadastrado), enquanto não há provedor de e-mail configurado.
 * O link é de uso único, vale 24 horas e invalida links anteriores; usá-lo encerra todas as sessões da conta.
 *
 * Uso:
 *   npm run user:reset-link -- --email pessoa@exemplo.com
 *
 * Antes de entregar o link, confirme a identidade da pessoa. Nunca envie o link para um e-mail ou telefone
 * informado só no pedido de suporte.
 */
import pg from 'pg';
import { ownerConfig } from '../config.js';
import { createResetLink, RESET_TTL_MINUTES } from '../services/password-reset.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg('email')?.trim().toLowerCase();
  if (!email) throw new Error('Informe --email.');
  const db = new pg.Client({ connectionString: ownerConfig.databaseUrl });
  await db.connect();
  try {
    const user = (await db.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE email = $1', [email])).rows[0];
    if (!user) throw new Error('Não há conta com este e-mail.');
    const link = await createResetLink(user.id, 'suporte', null, db);
    await db.query(
      "INSERT INTO security_events (user_id, event, metadata) VALUES ($1, 'password.reset_link_support', '{}'::jsonb)",
      [user.id],
    );
    console.log(`Link de redefinição para ${user.name} (válido por ${RESET_TTL_MINUTES.suporte / 60} h, uso único):`);
    console.log(link);
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(`Erro: ${err.message}`);
  process.exit(1);
});
