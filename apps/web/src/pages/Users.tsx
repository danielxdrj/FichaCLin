import { useCallback, useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, patch, post } from '../lib/api';
import { formatDate, ROLE_LABEL } from '../lib/format';
import { useSession } from '../lib/session';
import {
  Button, ConfirmDialog, EmptyState, ErrorAlert, Field, Input, Modal, Segmented, Select, Skeleton, Status, useToast,
} from '../components/ui';

/** Rótulos das permissões definidas no backend (domain/permissions.ts). Nenhuma permissão nova é criada aqui. */
const PERM_LABEL: Record<string, string> = {
  'patients:read': 'Ver cadastro de pacientes e agenda',
  'patients:write': 'Editar cadastro de pacientes e agenda',
  'clinical:read': 'Ver dados clínicos',
  'clinical:write': 'Registrar atendimento',
  'anamnesis:template': 'Editar modelo de anamnese',
  export: 'Exportar prontuário',
  'users:manage': 'Gerenciar usuários',
  'clinic:manage': 'Configurar consultório',
  'audit:read': 'Ver auditoria',
  'support:manage': 'Autorizar acesso do suporte',
};
/** Espelha OWNER_ONLY do backend; o servidor é quem aplica a regra. */
const OWNER_ONLY = ['users:manage', 'clinic:manage', 'audit:read', 'support:manage'];

interface UserRow {
  membershipId: string; userId: string; name: string; email: string; cro: string | null; role: string;
  permissions: string[] | null; effectivePermissions: string[]; active: boolean; mfaEnabled: boolean;
}
interface Catalog { permissions: string[]; roleDefaults: Record<string, string[]> }
type Filter = 'todos' | 'ativos' | 'inativos';

/**
 * Usuários e papéis (REQ-22).
 * Causa do problema anterior: a tela não tinha "usuário selecionado"; a matriz de permissões só era
 * recarregada ao trocar o papel. Agora o usuário selecionado fica no endereço (?usuario=) e o painel
 * de permissões é derivado sempre da lista vinda do servidor — a mesma fonte de dados da tabela.
 */
interface Invitation { id: string; email: string; role: string; name: string | null; createdAt: string; createdBy: string; expiresAt: string; status: 'pendente' | 'aceito' | 'revogado' | 'expirado' }

export function UsersPage() {
  const { me, writable } = useSession();
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [params, setParams] = useSearchParams();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [filter, setFilter] = useState<Filter>('todos');
  const [error, setError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<{ title: string; message: string; label: string; danger?: boolean; run: () => Promise<void> } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const readOnly = !writable;

  const load = useCallback(async () => {
    try {
      const [r, inv] = await Promise.all([
        api<{ users: UserRow[]; catalog: Catalog }>('/users'),
        api<{ invitations: Invitation[] }>('/invitations'),
      ]);
      setUsers(r.users);
      setCatalog(r.catalog);
      setInvitations(inv.invitations);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const visible = useMemo(
    () => (users ?? []).filter((u) => (filter === 'todos' ? true : filter === 'ativos' ? u.active : !u.active)),
    [users, filter],
  );
  const selectedId = params.get('usuario');
  const selected = users?.find((u) => u.membershipId === selectedId) ?? visible[0] ?? null;

  function select(u: UserRow) {
    setParams((p) => { p.set('usuario', u.membershipId); return p; }, { replace: true });
  }

  /** Toda alteração vai ao servidor; a tela recarrega a lista e mantém a seleção. */
  async function change(u: UserRow, body: object, done: string) {
    setError(null);
    setBusy(true);
    try {
      await patch(`/memberships/${u.membershipId}`, body);
      await load();
      toast.show(done);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const counts = {
    todos: users?.length ?? 0,
    ativos: users?.filter((u) => u.active).length ?? 0,
    inativos: users?.filter((u) => !u.active).length ?? 0,
  };

  return (
    <>
      <div className="section-head" style={{ marginBottom: 16 }}>
        <div>
          <h2>Usuários e papéis</h2>
          <p>Novas pessoas entram por convite e criam a própria senha. Toda alteração de papel ou permissão fica registrada na auditoria.</p>
        </div>
        {!readOnly && <Button variant="primary" icon="userPlus" onClick={() => setAdding(true)}>Convidar pessoa</Button>}
      </div>
      <ErrorAlert error={error} />
      {invitations.some((i) => i.status === 'pendente') && (
        <PendingInvitations items={invitations.filter((i) => i.status === 'pendente')} readOnly={readOnly}
          onRevoke={(i) => setConfirm({ title: 'Cancelar convite', label: 'Cancelar convite', danger: true,
            message: `O link enviado para ${i.email} deixa de funcionar. Você pode convidar de novo depois.`,
            run: async () => { try { await post(`/invitations/${i.id}/revoke`); await load(); toast.show('Convite cancelado'); } catch (err) { setError(err); } } })} />
      )}
      {!users || !catalog ? <Skeleton rows lines={5} /> : (
        <div className="master-detail">
          <div>
            <div className="toolbar">
              <Segmented<Filter> label="Filtrar usuários" value={filter} onChange={setFilter} options={[
                ['todos', `Todos (${counts.todos})`], ['ativos', `Ativos (${counts.ativos})`], ['inativos', `Inativos (${counts.inativos})`],
              ]} />
            </div>
            {visible.length === 0 ? (
              <EmptyState title="Nenhum usuário neste filtro" />
            ) : (
              <div className="table-wrap">
                <table className="table" aria-label="Usuários do consultório">
                  <thead><tr><th>Usuário</th><th>Papel</th><th>Situação</th><th>2FA</th></tr></thead>
                  <tbody>
                    {visible.map((u) => {
                      const isSel = selected?.membershipId === u.membershipId;
                      return (
                        <tr key={u.membershipId} className={`clickable ${isSel ? 'selected' : ''}`} tabIndex={0}
                          aria-selected={isSel} onClick={() => select(u)}
                          onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(u); } }}>
                          <td>
                            <span className="primary">{u.name}</span>{u.userId === me?.user.id && <span className="subtle"> (você)</span>}
                            <div className="subtle">{u.email}</div>
                          </td>
                          <td>{ROLE_LABEL[u.role]}{u.permissions && u.role !== 'owner' && <div className="subtle">personalizado</div>}</td>
                          <td>{u.active ? <Status tone="ok">Ativo</Status> : <Status tone="off">Inativo</Status>}</td>
                          <td>{u.mfaEnabled ? <Status tone="ok">Ativo</Status> : <Status tone="warn">Não configurado</Status>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="detail">
            {selected && (
              <UserDetail key={selected.membershipId} user={selected} catalog={catalog} isSelf={selected.userId === me?.user.id}
                readOnly={readOnly} busy={busy}
                onRole={(role) => {
                  const run = () => change(selected, { role, permissions: null }, `Papel alterado para ${ROLE_LABEL[role]}.`);
                  if (role === 'owner') {
                    setConfirm({ title: 'Tornar proprietário(a)', label: 'Tornar proprietário(a)', danger: true, run,
                      message: `${selected.name} passa a ter acesso total: usuários, auditoria, dados do consultório e autorização do suporte.` });
                  } else if (selected.permissions) {
                    setConfirm({ title: 'Trocar papel', label: 'Trocar papel', run,
                      message: `${selected.name} tem permissões personalizadas. Ao trocar o papel, as permissões voltam ao padrão de ${ROLE_LABEL[role]}.` });
                  } else run();
                }}
                onPerms={(perms) => change(selected, { permissions: perms }, 'Permissões atualizadas.')}
                onActive={(active) => setConfirm({
                  title: active ? 'Reativar usuário' : 'Desativar usuário', label: active ? 'Reativar' : 'Desativar', danger: !active,
                  message: active
                    ? `${selected.name} volta a acessar este consultório com o papel ${ROLE_LABEL[selected.role]}.`
                    : `${selected.name} deixa de acessar este consultório. O histórico e a auditoria são mantidos, e é possível reativar depois.`,
                  run: () => change(selected, { active }, active ? 'Usuário reativado.' : 'Usuário desativado.'),
                })}
              />
            )}
          </div>
        </div>
      )}

      {adding && <InviteModal onClose={() => setAdding(false)} onCreated={load} />}
      {confirm && (
        <ConfirmDialog title={confirm.title} message={confirm.message} confirmLabel={confirm.label} danger={confirm.danger}
          onCancel={() => setConfirm(null)} onConfirm={async () => { const c = confirm; setConfirm(null); await c.run(); }} />
      )}
    </>
  );
}

function UserDetail({ user, catalog, isSelf, readOnly, busy, onRole, onPerms, onActive }: {
  user: UserRow; catalog: Catalog; isSelf: boolean; readOnly: boolean; busy: boolean;
  onRole: (role: string) => void; onPerms: (perms: string[] | null) => void; onActive: (active: boolean) => void;
}) {
  const isOwner = user.role === 'owner';
  const defaults = catalog.roleDefaults[user.role] ?? [];
  const editable = !readOnly && !isOwner && !busy;
  const assignable = catalog.permissions.filter((p) => !OWNER_ONLY.includes(p));

  function toggle(perm: string, on: boolean) {
    const next = on ? [...user.effectivePermissions, perm] : user.effectivePermissions.filter((p) => p !== perm);
    onPerms(next);
  }

  return (
    <div className="panel">
      <div className="panel-pad stack" style={{ gap: 14 }}>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2 style={{ fontSize: 16 }}>{user.name}</h2>
            <div className="subtle">{user.email}{user.cro ? ` · ${user.cro}` : ''}</div>
            <div className="row wrap" style={{ marginTop: 8, gap: 16 }}>
              {user.active ? <Status tone="ok">Ativo</Status> : <Status tone="off">Inativo</Status>}
              {user.mfaEnabled ? <Status tone="ok">2FA ativo</Status> : <Status tone="warn">2FA não configurado</Status>}
            </div>
          </div>
        </div>

        <div className="form-grid">
          <Field className="col-8" label="Papel atribuído" hint={isSelf ? 'Você não pode alterar o seu próprio papel.' : undefined}>
            <Select value={user.role} disabled={readOnly || isSelf || busy} onChange={(e) => onRole(e.target.value)}
              options={Object.entries(ROLE_LABEL)} />
          </Field>
          <div className="col-4" style={{ display: 'flex', alignItems: 'flex-end' }}>
            <button className={`btn ${user.active ? 'btn-danger' : ''}`} style={{ width: '100%' }}
              disabled={readOnly || isSelf || busy} onClick={() => onActive(!user.active)}>
              {user.active ? 'Desativar' : 'Reativar'}
            </button>
          </div>
        </div>
      </div>

      <div className="divider" />

      <div className="panel-pad">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <div>
            <h3>Permissões efetivas</h3>
            <p className="subtle">
              {isOwner
                ? 'Proprietário(a) tem todas as permissões. Não é possível restringir.'
                : user.permissions
                  ? `Personalizadas a partir do padrão de ${ROLE_LABEL[user.role]}.`
                  : `Padrão do papel ${ROLE_LABEL[user.role]}.`}
            </p>
          </div>
          {user.permissions && !isOwner && (
            <button className="btn btn-sm" disabled={!editable} onClick={() => onPerms(null)}>Restaurar padrão</button>
          )}
        </div>
        <div className="perm-list" role="list" aria-label={`Permissões de ${user.name}`}>
          {assignable.map((p) => {
            const on = user.effectivePermissions.includes(p);
            const isDefault = defaults.includes(p);
            const source = isOwner ? 'Do papel' : on && isDefault ? 'Do papel' : on ? 'Concedida a mais' : isDefault ? 'Removida do padrão' : '';
            const cls = source === 'Concedida a mais' ? 'extra' : source === 'Removida do padrão' ? 'removed' : '';
            const id = `perm-${user.membershipId}-${p}`;
            return (
              <div className="perm-row" role="listitem" key={p}>
                <input id={id} type="checkbox" checked={on} disabled={!editable} onChange={(e) => toggle(p, e.target.checked)} />
                <label htmlFor={id}>{PERM_LABEL[p] ?? p}</label>
                <span className={`perm-source ${cls}`}>{source}</span>
              </div>
            );
          })}
          {OWNER_ONLY.map((p) => (
            <div className="perm-row" role="listitem" key={p}>
              <input type="checkbox" checked={isOwner} disabled aria-label={PERM_LABEL[p]} />
              <span className={isOwner ? '' : 'muted'}>{PERM_LABEL[p]}</span>
              <span className="perm-source">{isOwner ? 'Do papel' : 'Exclusiva do(a) proprietário(a)'}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function PendingInvitations({ items, readOnly, onRevoke }: { items: Invitation[]; readOnly: boolean; onRevoke: (i: Invitation) => void }) {
  return (
    <div className="panel" style={{ marginBottom: 18 }}>
      <div className="panel-pad" style={{ paddingBottom: 6 }}>
        <h3>Convites aguardando aceite ({items.length})</h3>
      </div>
      <div className="table-wrap">
        <table className="table" aria-label="Convites pendentes">
          <thead><tr><th>E-mail</th><th>Papel</th><th>Válido até</th><th>Convidado por</th><th><span className="sr-only">Ações</span></th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <td><span className="primary">{i.email}</span>{i.name && <div className="subtle">{i.name}</div>}</td>
                <td>{ROLE_LABEL[i.role]}</td>
                <td className="tnum">{formatDate(i.expiresAt)}</td>
                <td>{i.createdBy}</td>
                <td style={{ textAlign: 'right' }}>{!readOnly && <button className="btn btn-sm btn-ghost" onClick={() => onRevoke(i)}>Cancelar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Convite por link de uso único (vale 7 dias). A pessoa cria a própria senha — o dono nunca define nem conhece
 * a senha de ninguém. Sem e-mail configurado no Fichaclin, o link é copiado e enviado por um canal de confiança.
 */
function InviteModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ name: '', email: '', role: 'reception', cro: '' });
  const [result, setResult] = useState<{ link: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await post<{ link: string; expiresAt: string }>('/invitations', { ...form, name: form.name || null, cro: form.cro || null });
      setResult(r);
      onCreated();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(result!.link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  if (result) {
    return (
      <Modal title="Convite criado" onClose={onClose} footer={<Button variant="primary" data-close onClick={onClose}>Concluir</Button>}>
        <div className="stack">
          <p>Envie este link para <strong>{form.email}</strong> por um canal de confiança (WhatsApp ou e-mail da própria pessoa).
            Ele vale até {formatDate(result.expiresAt)} e pode ser usado uma vez.</p>
          <div className="input-group">
            <input className="input" readOnly value={result.link} aria-label="Link do convite" onFocus={(e) => e.target.select()} />
          </div>
          <div className="row">
            <Button icon="copy" onClick={copy}>{copied ? 'Link copiado' : 'Copiar link'}</Button>
          </div>
          <p className="subtle">Por segurança, o link aparece só agora. Se perder, cancele o convite e crie outro.</p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Convidar pessoa para a equipe" onClose={onClose} closeOnBackdrop={false}>
      <form className="stack" onSubmit={submit}>
        <Field label="E-mail da pessoa"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></Field>
        <Field label="Nome (opcional)" hint="Sugestão para o cadastro; a pessoa confirma ao aceitar."><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <div className="form-grid">
          <Field className="col-6" label="Papel">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} options={Object.entries(ROLE_LABEL)} />
          </Field>
          <Field className="col-6" label={form.role === 'dentist' ? 'CRO *' : 'CRO'}>
            <Input value={form.cro} onChange={(e) => setForm({ ...form, cro: e.target.value })} required={form.role === 'dentist'} placeholder="CRO-SP 12345" />
          </Field>
        </div>
        <p className="subtle">A pessoa recebe um link, cria a própria senha e entra direto neste consultório. Quem já usa o Fichaclin entra com a senha que já tem.</p>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Criando…">Criar convite</Button>
        </div>
      </form>
    </Modal>
  );
}
