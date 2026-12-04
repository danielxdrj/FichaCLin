/**
 * Cria (ou reaproveita) um usuário e o vincula a um consultório escolhido explicitamente: com uma função de
 * atendimento (--role), como Master da conta daquele consultório (--master), ou as duas coisas.
 * A senha é digitada no terminal e nunca aparece na tela nem em argumentos de linha de comando.
 *
 * Uso:
 *   npm run user:create -- --email voce@exemplo.com --name "Seu Nome" --clinic <id-do-consultório>
 *                          [--role dentist|reception] [--master] [--cro "CRO-SP 12345"] [--force]
 *   npm run user:create -- ... --all-clinics      (só ambiente LOCAL: vincula a todos os consultórios)
 *
 * Regras de segurança (REQ-22/REQ-30):
 *   - o consultório precisa ser informado; em produção, --all-clinics é recusado;
 *   - um vínculo existente só muda de função ou é reativado com --force;
 *   - cada vínculo criado ou alterado, e cada Master adicionado, fica na auditoria do consultório
 *     (ações membership.cli e account.master_cli).
 *
 * 2FA: cada pessoa ativa o próprio autenticador em Configurações · Segurança (REQ-24).
 */
import pg from 'pg';
import { config, ownerConfig } from '../config.js';
import { hashPassword, passwordProblems } from '../services/password.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

/** Lê uma linha do terminal sem ecoar os caracteres. */
function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) return reject(new Error('Rode este comando em um terminal interativo.'));
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(value);
        }
        if (c === '\u0003') process.exit(130); // Ctrl+C
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const email = arg('email')?.trim().toLowerCase();
  const name = arg('name')?.trim();
  const cro = arg('cro')?.trim() ?? null;
  const role = arg('role') ?? null;
  const master = flag('master');
  const clinicArg = arg('clinic');
  const allClinics = flag('all-clinics');
  const force = flag('force');
  if (!email || !name) throw new Error('Informe --email e --name.');
  if (!role && !master) throw new Error('Informe --role dentist|reception (função de atendimento), --master (administra a conta), ou os dois.');
  if (role && !['dentist', 'reception'].includes(role)) throw new Error('--role deve ser dentist ou reception. Para administrar a conta, use --master.');
  if (role === 'dentist' && !cro) throw new Error('Dentista precisa de --cro.');
  if (!clinicArg && !allClinics) throw new Error('Informe o consultório com --clinic <id> (ou --all-clinics no ambiente local).');
  if (allClinics && config.isProd) throw new Error('--all-clinics não é permitido em produção: informe --clinic <id>.');

  const db = new pg.Client({ connectionString: ownerConfig.databaseUrl });
  await db.connect();
  try {
    const clinics = allClinics
      ? (await db.query<{ id: string; name: string; account_id: string }>('SELECT id, name, account_id FROM clinics ORDER BY name')).rows
      : (await db.query<{ id: string; name: string; account_id: string }>('SELECT id, name, account_id FROM clinics WHERE id::text = $1', [clinicArg])).rows;
    if (!clinics.length) throw new Error('Consultório não encontrado.');

    let user = (await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email])).rows[0];
    if (!user) {
      const password = await askHidden('Escolha uma senha (mín. 10 caracteres, letras e números): ');
      const problem = passwordProblems(password);
      if (problem) throw new Error(problem);
      if (password !== (await askHidden('Repita a senha: '))) throw new Error('As senhas não conferem.');
      user = (
        await db.query<{ id: string }>(
          'INSERT INTO users (email, name, cro, password_hash) VALUES ($1, $2, $3, $4) RETURNING id',
          [email, name, cro, await hashPassword(password)],
        )
      ).rows[0];
      console.log(`Usuário criado: ${email}`);
    } else {
      console.log(`Usuário já existe: ${email} (senha mantida)`);
    }

    for (const c of clinics) {
      if (master) {
        await db.query('BEGIN');
        try {
          const added = await db.query(
            `INSERT INTO account_masters (account_id, user_id)
             SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM account_masters WHERE account_id = $1 AND user_id = $2 AND revoked_at IS NULL)`,
            [c.account_id, user.id],
          );
          if (added.rowCount) {
            // Sem usuário autor: a ação foi feita pela equipe de operação, fora do sistema.
            await db.query(
              `INSERT INTO audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
               VALUES ($1, NULL, 'account.master_cli', 'account', $2, $3)`,
              [c.id, c.account_id, { via: 'cli', targetUserId: user.id }],
            );
          }
          await db.query('COMMIT');
          console.log(added.rowCount ? `  Master da conta de "${c.name}"` : `  "${c.name}": já é Master da conta.`);
        } catch (err) {
          await db.query('ROLLBACK');
          throw err;
        }
      }
      if (!role) continue;
      const current = (
        await db.query<{ id: string; role: string; active: boolean }>(
          'SELECT id, role, active FROM memberships WHERE clinic_id = $1 AND user_id = $2',
          [c.id, user.id],
        )
      ).rows[0];
      if (current && (current.role !== role || !current.active) && !force) {
        console.log(`  "${c.name}": já vinculado como ${current.role}${current.active ? '' : ' (inativo)'}; nada alterado (use --force).`);
        continue;
      }
      if (current && current.role === role && current.active) {
        console.log(`  "${c.name}": já vinculado como ${role}.`);
        continue;
      }
      await db.query('BEGIN');
      try {
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO memberships (clinic_id, user_id, role) VALUES ($1, $2, $3)
           ON CONFLICT (clinic_id, user_id) DO UPDATE SET role = EXCLUDED.role, active = true
           RETURNING id`,
          [c.id, user.id, role],
        );
        // Sem usuário autor: a ação foi feita pela equipe de operação, fora do sistema.
        await db.query(
          `INSERT INTO audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
           VALUES ($1, NULL, 'membership.cli', 'membership', $2, $3)`,
          [c.id, rows[0].id, { via: 'cli', role, before: current ? { role: current.role, active: current.active } : null }],
        );
        await db.query('COMMIT');
      } catch (err) {
        await db.query('ROLLBACK');
        throw err;
      }
      console.log(`  vinculado a "${c.name}" como ${role}`);
    }
    if (master || role === 'dentist') console.log('Recomendado: ative a verificação em duas etapas em Minha conta · Segurança.');
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(`Erro: ${err.message}`);
  process.exit(1);
});
