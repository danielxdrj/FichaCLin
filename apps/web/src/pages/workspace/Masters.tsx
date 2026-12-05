import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, del, post } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useSession } from '../../lib/session';
import { useWorkspace, type WorkspaceMaster } from '../../components/WorkspaceLayout';
import {
  Button, Card, ConfirmDialog, ErrorAlert, Field, Modal, PageHead, PasswordInput, Select, Status, useToast,
} from '../../components/ui';

interface Candidate { userId: string; name: string; email: string }

/**
 * Workspace · Masters. Master é quem administra a conta: todas as clínicas, as pessoas e os acessos.
 * - Qualquer Master torna Master alguém que já trabalha numa clínica da conta.
 * - Só o responsável pela assinatura tira a condição de Master de outra pessoa; cada um pode sair por conta própria.
 * - O responsável (quem contratou) nunca deixa de ser Master; ele pode transferir a responsabilidade para outro
 *   Master, confirmando com a senha.
 */
export function WorkspaceMastersPage() {
  const { accountId, overview, reload } = useWorkspace();
  const { me, refresh } = useSession();
  const toast = useToast();
  const { account, masters } = overview;
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [removing, setRemoving] = useState<WorkspaceMaster | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const responsible = masters.find((m) => m.responsible);
  const others = masters.filter((m) => !m.responsible);

  // Pode virar Master quem já trabalha (com acesso ativo) em alguma clínica da conta.
  const loadCandidates = useCallback(async () => {
    try {
      const r = await api<{ people: { userId: string; name: string; email: string; master: boolean; access: { active: boolean }[] }[] }>(
        `/workspace/accounts/${accountId}/people`,
      );
      setCandidates(r.people.filter((p) => !p.master && p.access.some((a) => a.active)));
    } catch (err) {
      setError(err);
    }
  }, [accountId]);
  useEffect(() => { loadCandidates(); }, [loadCandidates]);

  async function done(text: string) {
    // A sessão também muda (contas que a pessoa administra, quem responde pela assinatura).
    await Promise.all([reload(), loadCandidates(), refresh()]);
    toast.show(text);
  }

  async function remove(m: WorkspaceMaster) {
    setBusy(true);
    setError(null);
    try {
      await del(`/workspace/accounts/${accountId}/masters/${m.userId}`);
      setRemoving(null);
      await done(m.userId === me?.user.id ? 'Você deixou de ser Master desta conta' : `${m.name} deixou de ser Master`);
    } catch (err) {
      setRemoving(null);
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title="Masters"
        subtitle="Quem administra a clínica: todas as unidades, as pessoas e os acessos. Ser Master é gestão; atender depende da função em cada unidade."
        actions={<Button variant="primary" icon="key" onClick={() => setAdding(true)}>Tornar alguém Master</Button>} />
      <ErrorAlert error={error} />
      <div className="grid-2">
        <Card title={`Masters da conta (${masters.length})`} bodyClass="">
          <div className="table-wrap">
            <table className="table" aria-label="Masters da conta">
              <thead><tr><th>Pessoa</th><th>Desde</th><th>2FA</th><th><span className="sr-only">Ações</span></th></tr></thead>
              <tbody>
                {masters.map((m) => {
                  const isSelf = m.userId === me?.user.id;
                  return (
                    <tr key={m.userId}>
                      <td>
                        <span className="primary">{m.name}</span>{isSelf && <span className="subtle"> (você)</span>}
                        <div className="subtle">{m.email}</div>
                        {m.responsible && <span className="tag brand" style={{ marginTop: 4 }}>Responsável pela assinatura</span>}
                      </td>
                      <td className="tnum">{formatDate(m.since)}</td>
                      <td>{m.mfaEnabled ? <Status tone="ok">Ativo</Status> : <Status tone="warn">Não configurado</Status>}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {!m.responsible && (account.responsible || isSelf) && (
                          <button className="btn btn-sm btn-ghost" onClick={() => setRemoving(m)}>{isSelf ? 'Deixar de ser Master' : 'Tirar'}</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="stack">
          <Card title="Responsável pela assinatura">
            <div className="stack" style={{ gap: 10 }}>
              <p className="muted">
                <strong>{responsible?.name ?? '—'}</strong>{account.responsible ? ' (você)' : ''} contratou o Fichaclin e responde pela assinatura.
                Por isso nunca deixa de ser Master.
              </p>
              {account.responsible ? (
                <>
                  <p className="subtle">
                    Se outra pessoa passar a responder pela conta, transfira a responsabilidade para ela. Ela precisa já ser Master.
                    Você continua Master, e a nova responsável decide depois.
                  </p>
                  <div><Button disabled={others.length === 0} onClick={() => setTransferring(true)}>Transferir a assinatura</Button></div>
                  {others.length === 0 && <p className="subtle">Antes, torne Master a pessoa que vai assumir.</p>}
                </>
              ) : (
                <p className="subtle">
                  Só o(a) responsável transfere a assinatura e tira a condição de Master de outra pessoa. Se ele(a) não puder mais
                  responder pela conta, fale com o suporte do Fichaclin com a documentação que comprove a mudança.
                </p>
              )}
            </div>
          </Card>
          <div className="alert info" role="note">
            <span>Toda mudança de Master e de responsável fica registrada na auditoria de cada unidade da clínica e na atividade recente da pessoa envolvida.</span>
          </div>
        </div>
      </div>

      {adding && (
        <AddMasterModal accountId={accountId} candidates={candidates} onClose={() => setAdding(false)}
          onDone={async (name) => { setAdding(false); await done(`${name} agora é Master da conta`); }} />
      )}
      {transferring && (
        <TransferModal accountId={accountId} masters={others} onClose={() => setTransferring(false)}
          onDone={async (name) => { setTransferring(false); await done(`${name} agora responde pela assinatura`); }} />
      )}
      {removing && (
        <ConfirmDialog danger busy={busy}
          title={removing.userId === me?.user.id ? 'Deixar de ser Master' : 'Tirar a condição de Master'}
          confirmLabel={removing.userId === me?.user.id ? 'Deixar de ser Master' : 'Tirar'}
          message={removing.userId === me?.user.id
            ? 'Você deixa de administrar esta conta e perde o acesso ao Workspace dela. A sua função nas unidades continua a mesma. Só outro Master pode devolver.'
            : `${removing.name} deixa de administrar a conta na hora. A função dela nas unidades continua a mesma.`}
          onCancel={() => setRemoving(null)} onConfirm={() => remove(removing)} />
      )}
    </>
  );
}

function AddMasterModal({ accountId, candidates, onClose, onDone }: {
  accountId: string; candidates: Candidate[] | null; onClose: () => void; onDone: (name: string) => void;
}) {
  const [userId, setUserId] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const chosen = candidates?.find((c) => c.userId === userId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    setError(null);
    setBusy(true);
    try {
      await post(`/workspace/accounts/${accountId}/masters`, { userId });
      onDone(chosen.name);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal title="Tornar alguém Master" onClose={onClose} closeOnBackdrop={false}>
      <form className="stack" onSubmit={submit}>
        {candidates && candidates.length === 0 ? (
          <div className="alert info" role="note">
            <span>Só quem já trabalha numa unidade da clínica pode se tornar Master. Convide a pessoa em Usuários e acessos e, depois do aceite, volte aqui.</span>
          </div>
        ) : (
          <Field label="Pessoa" hint="Aparecem as pessoas com acesso ativo a alguma unidade da clínica.">
            <Select value={userId} onChange={(e) => setUserId(e.target.value)} required disabled={!candidates}
              options={[['', candidates ? 'Escolha a pessoa' : 'Carregando…'], ...(candidates ?? []).map((c) => [c.userId, `${c.name} · ${c.email}`] as [string, string])]} />
          </Field>
        )}
        <p className="muted">
          Um Master administra a conta inteira: cria unidades, convida e tira pessoas, define funções e áreas, vê a auditoria
          e torna outras pessoas Master. Não passa a ver dados de pacientes por isso: o atendimento continua seguindo a função dela.
        </p>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" data-close onClick={onClose}>Cancelar</button>
          <Button type="submit" variant="primary" busy={busy} disabled={!chosen}>Tornar Master</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Transferência da responsabilidade pela assinatura: só o responsável atual, para outro Master, com a senha. */
function TransferModal({ accountId, masters, onClose, onDone }: {
  accountId: string; masters: WorkspaceMaster[]; onClose: () => void; onDone: (name: string) => void;
}) {
  const [userId, setUserId] = useState(masters.length === 1 ? masters[0].userId : '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const chosen = masters.find((m) => m.userId === userId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    setError(null);
    setBusy(true);
    try {
      await post(`/workspace/accounts/${accountId}/transfer`, { userId, password });
      onDone(chosen.name);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal title="Transferir a assinatura" onClose={onClose} closeOnBackdrop={false}>
      <form className="stack" onSubmit={submit}>
        <Field label="Novo(a) responsável" hint="Só quem já é Master da conta pode assumir.">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)} required
            options={[['', 'Escolha o Master'], ...masters.map((m) => [m.userId, `${m.name} · ${m.email}`] as [string, string])]} />
        </Field>
        <div className="alert warning" role="note">
          <span>
            {chosen ? chosen.name : 'A pessoa escolhida'} passa a responder pela assinatura e a ser a única que pode transferi-la ou tirar
            Masters. Você continua Master, mas ela poderá tirar essa condição de você. Só ela (ou o suporte, com documentação) desfaz a transferência.
          </span>
        </div>
        <Field label="Sua senha" hint="Confirma que é você quem está transferindo.">
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Field>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" data-close data-autofocus onClick={onClose}>Cancelar</button>
          <Button type="submit" variant="danger" busy={busy} busyLabel="Transferindo…" disabled={!chosen || !password}>Transferir a assinatura</Button>
        </div>
      </form>
    </Modal>
  );
}
