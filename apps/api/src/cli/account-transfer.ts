/**
 * Troca o responsável pela assinatura de uma conta, pelo SUPORTE, quando o responsável atual não pode fazer a
 * transferência ele mesmo (saiu da sociedade, vendeu a clínica, faleceu).
 *
 * O caminho normal é o próprio responsável transferir pelo workspace, confirmando com a senha. Este comando é a
 * exceção: só rode depois de receber e arquivar o documento que comprova o direito de quem assume
 * (contrato social, procuração, alvará judicial), e cite esse documento em --reason.
 *
 * Uso:
 *   npm run account:transfer -- --account <id-da-conta> --email novo.responsavel@exemplo.com --reason "Contrato social de 01/12/2026, chamado 123"
 *
 * O que acontece:
 *   - quem assume vira Master da conta (se ainda não for) e passa a ser o responsável pela assinatura;
 *   - o responsável anterior continua Master comum (para tirá-lo, o novo responsável usa o workspace);
 *   - a troca fica na auditoria de cada clínica da conta (ação account.owner_transferred_cli) e nos eventos de
 *     segurança das duas pessoas.
 */
import pg from 'pg';
import { ownerConfig } from '../config.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const accountId = arg('account')?.trim();
  const email = arg('email')?.trim().toLowerCase();
  const reason = arg('reason')?.trim();
  if (!accountId || !email) throw new Error('Informe --account <id-da-conta> e --email <novo responsável>.');
  if (!reason || reason.length < 10) throw new Error('Informe em --reason o documento que comprova a troca (mínimo de 10 caracteres).');

  const db = new pg.Client({ connectionString: ownerConfig.databaseUrl });
  await db.connect();
  try {
    const account = (
      await db.query<{ id: string; name: string; owner_user_id: string }>('SELECT id, name, owner_user_id FROM accounts WHERE id::text = $1', [accountId])
    ).rows[0];
    if (!account) throw new Error('Conta não encontrada.');
    const user = (await db.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE email = $1', [email])).rows[0];
    if (!user) throw new Error('Não há usuário com este e-mail. A pessoa precisa ter conta no Fichaclin antes de assumir a assinatura.');
    if (user.id === account.owner_user_id) {
      console.log(`${user.name} já é o responsável pela assinatura de "${account.name}". Nada alterado.`);
      return;
    }
    await db.query('BEGIN');
    try {
      await db.query(
        `INSERT INTO account_masters (account_id, user_id)
         SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM account_masters WHERE account_id = $1 AND user_id = $2 AND revoked_at IS NULL)`,
        [account.id, user.id],
      );
      await db.query('UPDATE accounts SET owner_user_id = $2 WHERE id = $1', [account.id, user.id]);
      // Sem usuário autor: a ação foi feita pela equipe de operação, fora do sistema.
      await db.query(
        `INSERT INTO audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
         SELECT c.id, NULL, 'account.owner_transferred_cli', 'account', $1, $2
           FROM clinics c WHERE c.account_id = $1 ORDER BY c.created_at, c.id`,
        [account.id, { via: 'cli', fromUserId: account.owner_user_id, toUserId: user.id, reason }],
      );
      await db.query(
        `INSERT INTO security_events (user_id, event, metadata)
         VALUES ($1, 'account.transferred_out', $3), ($2, 'account.transferred_in', $3)`,
        [account.owner_user_id, user.id, { via: 'suporte' }],
      );
      await db.query('COMMIT');
    } catch (err) {
      await db.query('ROLLBACK');
      throw err;
    }
    console.log(`Responsável pela assinatura de "${account.name}" agora é ${user.name} (${email}).`);
    console.log('O responsável anterior continua como Master comum.');
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(`Erro: ${err.message}`);
  process.exit(1);
});
