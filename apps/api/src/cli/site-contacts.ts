/**
 * Mensagens do "Fale conosco" do site institucional.
 *
 * Uso:
 *   npm run site:contacts
 *       Lista as mensagens ainda não atendidas (com --all, também as atendidas).
 *   npm run site:contacts -- done --id <id-da-mensagem>
 *       Marca a mensagem como atendida, depois de responder a quem escreveu.
 *
 * As mensagens são apagadas sozinhas depois do prazo de guarda (SITE_CONTACT_RETENTION_DAYS).
 */
import pg from 'pg';
import { ownerConfig } from '../config.js';
import { listSiteContacts, markSiteContactHandled, SITE_CONTACT_RETENTION_DAYS } from '../services/site-contacts.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const when = (d: Date) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(d);

async function main() {
  const command = process.argv[2];
  const db = new pg.Client({ connectionString: ownerConfig.databaseUrl });
  await db.connect();
  try {
    if (command === 'done') {
      const id = arg('id')?.trim();
      if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Informe --id <id-da-mensagem>.');
      const ok = await markSiteContactHandled(db, id);
      return console.log(ok ? 'Mensagem marcada como atendida.' : 'Mensagem não encontrada ou já atendida.');
    }
    if (command !== undefined && command !== 'list' && command !== '--all') throw new Error('Comando desconhecido. Use: list (padrão) ou done.');
    const all = process.argv.includes('--all');
    const rows = await listSiteContacts(db, { all });
    if (!rows.length) return console.log(all ? 'Nenhuma mensagem guardada.' : 'Nenhuma mensagem aguardando resposta.');
    for (const r of rows) {
      console.log(`${when(r.createdAt)}  ${r.name} <${r.email}>${r.phone ? ` · ${r.phone}` : ''}${r.handledAt ? `  [atendida em ${when(r.handledAt)}]` : ''}`);
      console.log(`    id ${r.id}`);
      for (const line of r.message.split('\n')) console.log(`    ${line}`);
      console.log('');
    }
    console.log(`As mensagens são apagadas ${SITE_CONTACT_RETENTION_DAYS} dias depois de recebidas.`);
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(`Erro: ${err.message}`);
  process.exit(1);
});
