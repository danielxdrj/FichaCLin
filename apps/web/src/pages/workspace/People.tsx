import { useCallback, useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, post, put } from '../../lib/api';
import { formatDate, ROLE_LABEL, roleLabel } from '../../lib/format';
import { useSession } from '../../lib/session';
import { useWorkspace } from '../../components/WorkspaceLayout';
import {
  Button, ConfirmDialog, EmptyState, ErrorAlert, Field, Input, Modal, PageHead, Segmented, Select, Skeleton, Status, Toggle, useToast,
} from '../../components/ui';

/** Áreas do Sistema que a função pode liberar (mesmas chaves da API: domain/permissions.ts, GRANTABLE). */
const AREA_LABEL: Record<string, string> = {
  'patients:read': 'Ver cadastro de pacientes e agenda',
  'patients:write': 'Editar cadastro de pacientes e agenda',
  'clinical:read': 'Ver dados clínicos (prontuário, odontograma, radiografias)',
  'clinical:write': 'Registrar atendimento',
  'anamnesis:template': 'Editar modelo de anamnese',
  export: 'Exportar prontuário',
};

interface Access {
  clinicId: string; membershipId: string; role: string; active: boolean;
  permissions: string[] | null; effectivePermissions: string[];
}
interface Person {
  userId: string; name: string; email: string; cro: string | null; mfaEnabled: boolean;
  master: boolean; responsible: boolean; access: Access[];
}
interface Invitation { id: string; clinicId: string; email: string; role: string; name: string | null; createdAt: string; expiresAt: string }
interface PeopleData {
  clinics: { id: string; name: string }[];
  people: Person[];
  invitations: Invitation[];
  catalog: { roles: string[]; permissions: string[]; roleDefaults: Record<string, string[]> };
  limits: { maxUsers: number | null };
}
interface AccessBody { role: string; permissions: string[] | null; active: boolean }
type Filter = 'todos' | 'com' | 'sem';
type Confirm = { title: string; message: string; label: string; danger?: boolean; run: () => Promise<void> };

/**
 * Workspace · Usuários e acessos. O Master decide, pessoa por pessoa, em quais clínicas da conta ela trabalha e,
 * em cada uma, a função e as áreas liberadas. Gente nova entra sempre por convite e cria a própria senha; liberar
 * outra clínica da mesma conta para quem já está nela não pede novo convite. Tudo fica na auditoria da clínica.
 */
export function WorkspacePeoplePage() {
  const { accountId, overview, reload: reloadOverview } = useWorkspace();
  const { me, refresh } = useSession();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<PeopleData | null>(null);
  const [filter, setFilter] = useState<Filter>('todos');
  const [error, setError] = useState<unknown>(null);
  const [inviting, setInviting] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const writable = overview.account.writable;

  const load = useCallback(async () => {
    try {
      setData(await api<PeopleData>(`/workspace/accounts/${accountId}/people`));
    } catch (err) {
      setError(err);
    }
  }, [accountId]);
  useEffect(() => { load(); }, [load]);

  const hasAccess = (p: Person) => p.access.some((a) => a.active);
  const visible = useMemo(
    () => (data?.people ?? []).filter((p) => (filter === 'todos' ? true : filter === 'com' ? hasAccess(p) : !hasAccess(p))),
    [data, filter],
  );
  const selected = data?.people.find((p) => p.userId === params.get('pessoa')) ?? visible[0] ?? null;
  // Sem clínica escolhida, a ficha abre na primeira clínica em que a pessoa já trabalha.
  const clinicId = data?.clinics.find((c) => c.id === params.get('clinica'))?.id
    ?? data?.clinics.find((c) => selected?.access.some((a) => a.clinicId === c.id && a.active))?.id
    ?? data?.clinics[0]?.id ?? '';
  const clinicName = (id: string) => data?.clinics.find((c) => c.id === id)?.name ?? 'Unidade';
  const several = (data?.clinics.length ?? 0) > 1;

  function select(key: 'pessoa' | 'clinica', value: string) {
    setParams((p) => { p.set(key, value); return p; }, { replace: true });
  }

  /** Toda alteração vai ao servidor; a tela recarrega a lista e mantém a seleção. */
  async function save(person: Person, clinic: string, body: AccessBody, done: string) {
    setError(null);
    setBusy(true);
    try {
      await put(`/workspace/accounts/${accountId}/people/${person.userId}/clinics/${clinic}`, body);
      await Promise.all([load(), reloadOverview()]);
      // Mudou o próprio acesso: a sessão (clínicas em que atende) precisa refletir.
      if (person.userId === me?.user.id) await refresh();
      toast.show(done);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const counts = {
    todos: data?.people.length ?? 0,
    com: data?.people.filter(hasAccess).length ?? 0,
    sem: data?.people.filter((p) => !hasAccess(p)).length ?? 0,
  };

  return (
    <>
      <PageHead title="Usuários e acessos"
        subtitle="Quem trabalha em cada unidade da clínica, com qual função e quais áreas. Novas pessoas entram por convite e criam a própria senha."
        actions={writable && <Button variant="primary" icon="userPlus" onClick={() => setInviting(true)}>Convidar pessoa</Button>} />
      <ErrorAlert error={error} />
      {!data ? <Skeleton rows lines={5} /> : (
        <>
          {data.invitations.length > 0 && (
            <div className="panel" style={{ marginBottom: 18 }}>
              <div className="panel-pad" style={{ paddingBottom: 6 }}>
                <h3>Convites aguardando aceite ({data.invitations.length})</h3>
              </div>
              <div className="table-wrap">
                <table className="table" aria-label="Convites pendentes">
                  <thead><tr><th>E-mail</th>{several && <th>Unidade</th>}<th>Função</th><th>Válido até</th><th><span className="sr-only">Ações</span></th></tr></thead>
                  <tbody>
                    {data.invitations.map((i) => (
                      <tr key={i.id}>
                        <td><span className="primary">{i.email}</span>{i.name && <div className="subtle">{i.name}</div>}</td>
                        {several && <td>{clinicName(i.clinicId)}</td>}
                        <td>{roleLabel(i.role)}</td>
                        <td className="tnum">{formatDate(i.expiresAt)}</td>
                        <td style={{ textAlign: 'right' }}>
                          {writable && (
                            <button className="btn btn-sm btn-ghost" onClick={() => setConfirm({
                              title: 'Cancelar convite', label: 'Cancelar convite', danger: true,
                              message: `O link enviado para ${i.email} deixa de funcionar. Você pode convidar de novo depois.`,
                              run: async () => {
                                try {
                                  await post(`/invitations/${i.id}/revoke`, undefined, i.clinicId);
                                  await Promise.all([load(), reloadOverview()]);
                                  toast.show('Convite cancelado');
                                } catch (err) {
                                  setError(err);
                                }
                              },
                            })}>Cancelar</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="master-detail">
            <div>
              <div className="toolbar">
                <Segmented<Filter> label="Filtrar pessoas" value={filter} onChange={setFilter} options={[
                  ['todos', `Todos (${counts.todos})`], ['com', `Com acesso (${counts.com})`], ['sem', `Sem acesso (${counts.sem})`],
                ]} />
              </div>
              {visible.length === 0 ? <EmptyState title="Ninguém neste filtro" /> : (
                <div className="table-wrap">
                  <table className="table" aria-label="Pessoas da conta">
                    <thead><tr><th>Pessoa</th><th>Acesso</th><th>2FA</th></tr></thead>
                    <tbody>
                      {visible.map((p) => {
                        const isSel = selected?.userId === p.userId;
                        const active = p.access.filter((a) => a.active);
                        return (
                          <tr key={p.userId} className={`clickable ${isSel ? 'selected' : ''}`} tabIndex={0} aria-selected={isSel}
                            onClick={() => select('pessoa', p.userId)}
                            onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select('pessoa', p.userId); } }}>
                            <td>
                              <span className="primary">{p.name}</span>{p.userId === me?.user.id && <span className="subtle"> (você)</span>}
                              <div className="subtle">{p.email}</div>
                            </td>
                            <td>
                              {active.length === 0 ? <span className="subtle">Não atende</span>
                                : active.map((a) => <div key={a.clinicId}>{several ? `${clinicName(a.clinicId)}: ` : ''}{roleLabel(a.role)}{a.permissions ? ' (personalizado)' : ''}</div>)}
                              {p.master && <span className="tag brand" style={{ marginTop: 4 }}>{p.responsible ? 'Master responsável' : 'Master'}</span>}
                            </td>
                            <td>{p.mfaEnabled ? <Status tone="ok">Ativo</Status> : <Status tone="warn">Não configurado</Status>}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {data.limits.maxUsers !== null && (
                <p className="subtle" style={{ marginTop: 10 }}>O plano permite até {data.limits.maxUsers} pessoas por unidade, contando os convites em aberto.</p>
              )}
            </div>

            <div className="detail">
              {selected && (
                <PersonDetail key={selected.userId} person={selected} data={data} clinicId={clinicId} isSelf={selected.userId === me?.user.id}
                  writable={writable} busy={busy} onClinic={(id) => select('clinica', id)}
                  onSave={(body, done, target) => save(selected, target ?? clinicId, body, done)} onConfirm={setConfirm} />
              )}
            </div>
          </div>
        </>
      )}

      {inviting && data && (
        <InviteModal clinics={data.clinics} roles={data.catalog.roles} defaultClinic={clinicId} onClose={() => setInviting(false)}
          onCreated={() => { load(); reloadOverview(); }} />
      )}
      {confirm && (
        <ConfirmDialog title={confirm.title} message={confirm.message} confirmLabel={confirm.label} danger={confirm.danger}
          onCancel={() => setConfirm(null)} onConfirm={async () => { const c = confirm; setConfirm(null); await c.run(); }} />
      )}
    </>
  );
}

/** Acesso de uma pessoa a uma clínica da conta: liga/desliga, função e áreas. */
function PersonDetail({ person, data, clinicId, isSelf, writable, busy, onClinic, onSave, onConfirm }: {
  person: Person; data: PeopleData; clinicId: string; isSelf: boolean; writable: boolean; busy: boolean;
  onClinic: (id: string) => void; onSave: (body: AccessBody, done: string, clinic?: string) => void; onConfirm: (c: Confirm) => void;
}) {
  const clinic = data.clinics.find((c) => c.id === clinicId);
  const access = person.access.find((a) => a.clinicId === clinicId);
  const active = Boolean(access?.active);
  const defaults = access ? data.catalog.roleDefaults[access.role] ?? [] : [];
  // Conta suspensa não amplia acesso (a API recusa); tirar acesso continua possível.
  const editable = writable && !busy;
  const who = isSelf ? 'Você' : person.name;

  /** Liga ou desliga o acesso a uma clínica da conta (a da ficha aberta ou qualquer outra, pela lista de clínicas). */
  function setActiveIn(targetId: string, on: boolean) {
    const target = data.clinics.find((c) => c.id === targetId);
    const current = person.access.find((a) => a.clinicId === targetId);
    if (on) {
      onClinic(targetId);
      // Volta com a função que a pessoa tinha; sem vínculo anterior (ou dentista sem CRO), começa pelo que ela pode ter.
      const keep = current && (current.role !== 'dentist' || person.cro);
      onSave(
        { role: keep ? current.role : person.cro ? 'dentist' : 'reception', permissions: keep ? current.permissions : null, active: true },
        `Acesso a ${target?.name} liberado.`,
        targetId,
      );
      return;
    }
    if (!current) return;
    onConfirm({
      title: 'Tirar o acesso', label: 'Tirar o acesso', danger: true,
      message: isSelf
        ? `Você deixa de atender em ${target?.name}. Como Master, continua administrando a unidade pelo Workspace.`
        : `${person.name} deixa de acessar ${target?.name}. O histórico e a auditoria são mantidos, e é possível liberar de novo depois.`,
      run: async () => onSave({ role: current.role, permissions: current.permissions, active: false }, 'Acesso retirado.', targetId),
    });
  }
  const setActive = (on: boolean) => setActiveIn(clinicId, on);
  const activeCount = data.clinics.filter((c) => person.access.some((a) => a.clinicId === c.id && a.active)).length;

  function setRole(role: string) {
    if (!access) return;
    const run = async () => onSave({ role, permissions: null, active: true }, `Função alterada para ${roleLabel(role)}.`);
    if (access.permissions) {
      onConfirm({
        title: 'Trocar a função', label: 'Trocar a função', run,
        message: `${who} tem áreas personalizadas. Ao trocar a função, as áreas voltam ao padrão de ${roleLabel(role)}.`,
      });
    } else run();
  }

  function toggleArea(perm: string, on: boolean) {
    if (!access) return;
    const next = on ? [...access.effectivePermissions, perm] : access.effectivePermissions.filter((p) => p !== perm);
    onSave({ role: access.role, permissions: next, active: true }, 'Áreas atualizadas.');
  }

  return (
    <div className="panel">
      <div className="panel-pad stack" style={{ gap: 14 }}>
        <div>
          <h2 style={{ fontSize: 16 }}>{person.name}{isSelf && <span className="subtle" style={{ fontWeight: 400 }}> (você)</span>}</h2>
          <div className="subtle">{person.email}{person.cro ? ` · ${person.cro}` : ''}</div>
          <div className="row wrap" style={{ marginTop: 8, gap: 12 }}>
            {person.mfaEnabled ? <Status tone="ok">2FA ativo</Status> : <Status tone="warn">2FA não configurado</Status>}
            {person.master && <Status tone="info" icon="key">{person.responsible ? 'Master responsável pela assinatura' : 'Master da conta'}</Status>}
          </div>
        </div>
        {person.master && (
          <p className="subtle">
            Como Master, {isSelf ? 'você administra' : 'administra'} todas as unidades da clínica pelo Workspace. A função abaixo define
            só o atendimento: sem função, {isSelf ? 'você não vê' : 'não vê'} dados de pacientes. <Link to="/workspace/masters">Ver Masters</Link>
          </p>
        )}
        {data.clinics.length > 1 && (
          <div>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
              <h3>Unidades que {isSelf ? 'você acessa' : 'acessa'}</h3>
              <span className="subtle">{activeCount} de {data.clinics.length}</span>
            </div>
            <p className="subtle">
              Marque só as unidades em que {isSelf ? 'você trabalha' : 'a pessoa trabalha'}: o mesmo login vale em todas as marcadas.
              {activeCount > 1
                ? ` No Sistema, ${isSelf ? 'você troca' : 'ela troca'} de unidade pelo botão Trocar unidade.`
                : ' Com duas ou mais marcadas, o Sistema mostra o botão Trocar unidade.'}
            </p>
            <div className="clinic-access-list" role="list" aria-label={`Unidades de ${person.name}`}>
              {data.clinics.map((c) => {
                const a = person.access.find((x) => x.clinicId === c.id);
                const on = Boolean(a?.active);
                const id = `clinica-${person.userId}-${c.id}`;
                return (
                  <div key={c.id} role="listitem" className={`clinic-access-row${c.id === clinicId ? ' selected' : ''}`}>
                    <input id={id} type="checkbox" checked={on} aria-label={`Acesso a ${c.name}`} disabled={busy || (!on && !writable)}
                      onChange={(e) => setActiveIn(c.id, e.target.checked)} />
                    <label htmlFor={id}>
                      <span>{c.name}</span>
                      <small className="subtle">{on && a ? roleLabel(a.role) + (a.permissions ? ' (personalizado)' : '') : 'Sem acesso'}</small>
                    </label>
                    {on && (
                      <button type="button" className="btn btn-sm btn-ghost" aria-pressed={c.id === clinicId} onClick={() => onClinic(c.id)}>
                        {c.id === clinicId ? 'Configurando' : 'Função e áreas'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {data.clinics.length > 1 && !active ? null : (
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1 }}>
            <strong>Atende em {clinic?.name}</strong>
            <p className="subtle">
              {active ? 'Entra no Sistema desta unidade com a função e as áreas abaixo.'
                : writable ? 'Sem acesso ao Sistema desta unidade. Ligue para escolher a função e as áreas.'
                : 'Sem acesso ao Sistema desta unidade. Com a conta em somente leitura, não é possível liberar novos acessos.'}
            </p>
          </div>
          {data.clinics.length === 1 && (
            <Toggle label={`Acesso de ${person.name} a ${clinic?.name}`} checked={active} disabled={busy || (!active && !writable)} onChange={setActive} />
          )}
        </div>
        )}
        {active && access && (
          <Field label="Função" hint={!person.cro ? 'Para ser dentista, a pessoa precisa informar o CRO em Minha conta.' : undefined}>
            <Select value={access.role} disabled={!editable} onChange={(e) => setRole(e.target.value)}
              options={data.catalog.roles.map((r) => [r, roleLabel(r)] as [string, string])} />
          </Field>
        )}
      </div>

      {active && access && (
        <>
          <div className="divider" />
          <div className="panel-pad">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <div>
                <h3>Áreas liberadas</h3>
                <p className="subtle">
                  {access.permissions ? `Personalizadas a partir do padrão de ${roleLabel(access.role)}.` : `Padrão da função ${roleLabel(access.role)}.`}
                </p>
              </div>
              {access.permissions && (
                <button className="btn btn-sm" disabled={!editable} onClick={() => onSave({ role: access.role, permissions: null, active: true }, 'Áreas voltaram ao padrão da função.')}>
                  Restaurar padrão
                </button>
              )}
            </div>
            <div className="perm-list" role="list" aria-label={`Áreas liberadas para ${person.name}`}>
              {data.catalog.permissions.map((p) => {
                const on = access.effectivePermissions.includes(p);
                const isDefault = defaults.includes(p);
                const source = on && isDefault ? 'Da função' : on ? 'Concedida a mais' : isDefault ? 'Removida do padrão' : '';
                const cls = source === 'Concedida a mais' ? 'extra' : source === 'Removida do padrão' ? 'removed' : '';
                const id = `area-${access.membershipId}-${p}`;
                return (
                  <div className="perm-row" role="listitem" key={p}>
                    <input id={id} type="checkbox" checked={on} disabled={!editable} onChange={(e) => toggleArea(p, e.target.checked)} />
                    <label htmlFor={id}>{AREA_LABEL[p] ?? p}</label>
                    <span className={`perm-source ${cls}`}>{source}</span>
                  </div>
                );
              })}
            </div>
            <p className="subtle" style={{ marginTop: 10 }}>
              Gerenciar pessoas, dados da clínica e das unidades, auditoria e o acesso do suporte não são áreas da função: são de quem é Master da conta.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Convite por link de uso único (vale 7 dias) para uma clínica da conta. A pessoa cria a própria senha: o Master
 * nunca define nem conhece a senha de ninguém. Sem e-mail configurado no Fichaclin, o link é copiado e enviado
 * por um canal de confiança.
 */
function InviteModal({ clinics, roles, defaultClinic, onClose, onCreated }: {
  clinics: { id: string; name: string }[]; roles: string[]; defaultClinic: string; onClose: () => void; onCreated: () => void;
}) {
  const [clinicId, setClinicId] = useState(defaultClinic);
  const [form, setForm] = useState({ name: '', email: '', role: 'reception', cro: '' });
  const [result, setResult] = useState<{ link: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const clinicName = clinics.find((c) => c.id === clinicId)?.name ?? 'a unidade';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await post<{ link: string; expiresAt: string }>('/invitations', { ...form, name: form.name || null, cro: form.cro || null }, clinicId);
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
    <Modal title="Convidar pessoa" onClose={onClose} closeOnBackdrop={false}>
      <form className="stack" onSubmit={submit}>
        {clinics.length > 1 && (
          <Field label="Unidade" hint="Depois do aceite, dá para liberar outras unidades da clínica sem novo convite.">
            <Select value={clinicId} onChange={(e) => setClinicId(e.target.value)} options={clinics.map((c) => [c.id, c.name] as [string, string])} />
          </Field>
        )}
        <Field label="E-mail da pessoa"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></Field>
        <Field label="Nome (opcional)" hint="Sugestão para o cadastro; a pessoa confirma ao aceitar."><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <div className="form-grid">
          <Field className="col-6" label="Função">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}
              options={roles.map((r) => [r, ROLE_LABEL[r] ?? r] as [string, string])} />
          </Field>
          <Field className="col-6" label={form.role === 'dentist' ? 'CRO *' : 'CRO'}>
            <Input value={form.cro} onChange={(e) => setForm({ ...form, cro: e.target.value })} required={form.role === 'dentist'} placeholder="CRO-SP 12345" />
          </Field>
        </div>
        <p className="subtle">A pessoa recebe um link, cria a própria senha e entra direto em {clinicName}. Quem já usa o Fichaclin entra com a senha que já tem.</p>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Criando…">Criar convite</Button>
        </div>
      </form>
    </Modal>
  );
}
