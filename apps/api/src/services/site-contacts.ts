import type pg from 'pg';

/**
 * Mensagens do "Fale conosco" do site, lidas pela equipe do Fichaclin (papel DONO do banco): usado pelo comando
 * site:contacts. A API em execução só grava (ela não tem permissão de leitura nesta tabela).
 */
type Db = Pick<pg.Client, 'query'>;

/** Por quantos dias a mensagem fica guardada antes de ser apagada pela rotina periódica. */
export const SITE_CONTACT_RETENTION_DAYS = 180;

export interface SiteContact {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  message: string;
  createdAt: Date;
  handledAt: Date | null;
}

/** Mensagens ainda não atendidas, da mais antiga para a mais nova (com `all`, também as atendidas). */
export async function listSiteContacts(db: Db, opts: { all?: boolean } = {}): Promise<SiteContact[]> {
  return (
    await db.query<SiteContact>(
      `SELECT id, name, email, phone, message, created_at AS "createdAt", handled_at AS "handledAt"
         FROM site_contacts
        WHERE $1 OR handled_at IS NULL
        ORDER BY created_at`,
      [opts.all === true],
    )
  ).rows;
}

/** Marca a mensagem como atendida. Devolve false se o identificador não existe ou já estava atendida. */
export async function markSiteContactHandled(db: Db, id: string): Promise<boolean> {
  const r = await db.query('UPDATE site_contacts SET handled_at = now() WHERE id = $1 AND handled_at IS NULL', [id]);
  return r.rowCount === 1;
}
