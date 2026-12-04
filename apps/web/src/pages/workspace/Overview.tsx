import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { post } from '../../lib/api';
import { rememberArea } from '../../lib/area';
import { formatDate, formatDateTime, PLAN_LABEL, roleLabel } from '../../lib/format';
import { formatPrice } from '../../lib/plans';
import { useSession } from '../../lib/session';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { Button, Card, ErrorAlert, Field, Input, Modal, PageHead, Status, useToast } from '../../components/ui';

/**
 * Workspace · Visão geral: as clínicas da conta, a situação da assinatura e quem administra.
 * Daqui o Master abre a gestão de cada clínica, entra no Sistema de uma em que atende, ou define a própria função
 * para passar a atender.
 */
export function WorkspaceOverviewPage() {
  const { accountId, overview, reload } = useWorkspace();
  const { me, refresh } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const { account, clinics, masters } = overview;
  const trialExpired = account.suspensionReason === 'trial_expired';
  const planRequired = account.suspensionReason === 'plan_required';
  const status: Record<string, ['ok' | 'info' | 'warn' | 'bad', string]> = {
    trial: ['info', 'Teste grátis'],
    active: ['ok', 'Ativa'],
    suspended: planRequired ? ['warn', 'Aguardando a escolha do plano']
      : trialExpired ? ['bad', 'Teste encerrado (somente leitura)']
      : account.suspensionReason === 'canceled' ? ['bad', 'Cancelada (somente leitura)']
      : ['bad', 'Suspensa por inadimplência (somente leitura)'],
  };
  const [tone, text] = status[account.billingStatus];
  const responsible = masters.find((m) => m.responsible);
  // O plano inclui uma clínica. As demais são adicionais (têm valor mensal próprio): exigem assinatura ativa e só
  // quem responde por ela cria (a API aplica a regra).
  const extraClinic = clinics.length >= account.includedClinics;
  const canAddClinic = account.writable && (!extraClinic || (account.billingStatus === 'active' && account.responsible));

  async function openClinic(clinicId: string) {
    setOpening(clinicId);
    try {
      await post('/auth/select-clinic', { clinicId });
      rememberArea('sistema');
      await refresh();
      navigate('/');
    } catch (err) {
      toast.show(err instanceof Error ? err.message : 'Não foi possível abrir a clínica.', 'error');
      setOpening(null);
    }
  }

  return (
    <>
      <PageHead title="Visão geral" subtitle={`Conta ${account.name}: as clínicas, as pessoas e a assinatura num só lugar.`} />
      <div className="grid-2">
        <Card title={`Clínicas (${clinics.length})`} bodyClass=""
          actions={account.writable && <Button variant="primary" size="sm" icon="plus" disabled={!canAddClinic} onClick={() => setAdding(true)}>Nova clínica</Button>}>
          <div className="table-wrap">
            <table className="table" aria-label="Clínicas da conta">
              <thead><tr><th>Clínica</th><th>Equipe</th><th>Você nesta clínica</th><th><span className="sr-only">Ações</span></th></tr></thead>
              <tbody>
                {clinics.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link className="primary" to={`/workspace/clinicas/${c.id}`} title={`Administrar ${c.name}`}>{c.name}</Link>
                      <div className="subtle">{c.city ?? 'Cidade não informada'}{c.requireMfa ? ' · exige verificação em duas etapas' : ''}</div>
                    </td>
                    <td>
                      {c.activePeople} {c.activePeople === 1 ? 'pessoa' : 'pessoas'}
                      {c.pendingInvitations > 0 && <div className="subtle">{c.pendingInvitations} {c.pendingInvitations === 1 ? 'convite pendente' : 'convites pendentes'}</div>}
                    </td>
                    <td>{c.myRole ? roleLabel(c.myRole) : <span className="subtle">Administra, sem atender</span>}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {c.myRole
                        ? <Button size="sm" icon="logIn" busy={opening === c.id} disabled={opening !== null} onClick={() => openClinic(c.id)}>Abrir no Sistema</Button>
                        : <Link className="btn btn-sm btn-ghost" to={`/workspace/pessoas?pessoa=${me?.user.id}&clinica=${c.id}`}>Definir minha função</Link>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {account.writable && !canAddClinic && (
            <p className="subtle panel-pad">
              {account.billingStatus === 'active'
                ? 'Uma clínica adicional muda o valor da assinatura: só quem responde por ela pode criar.'
                : 'Durante o teste grátis a conta tem uma clínica. Outras clínicas ficam disponíveis com a assinatura ativa.'}
            </p>
          )}
        </Card>

        <div className="stack">
          <Card title="Assinatura">
            <dl className="kv">
              <dt>Situação</dt><dd><Status tone={tone}>{text}</Status></dd>
              <dt>Plano</dt><dd>{account.plan ? PLAN_LABEL[account.plan] ?? account.plan : 'Ainda não escolhido'}</dd>
              {account.billingStatus === 'trial' && account.trialEndsAt && (
                <><dt>Teste grátis</dt><dd>{account.trialDaysLeft === 0 ? 'Termina hoje' : `Faltam ${account.trialDaysLeft} ${account.trialDaysLeft === 1 ? 'dia' : 'dias'}`}, até {formatDateTime(account.trialEndsAt)}</dd></>
              )}
              {trialExpired && account.trialEndsAt && (<><dt>Teste encerrado em</dt><dd>{formatDateTime(account.trialEndsAt)}</dd></>)}
              {account.periodEnd && (<><dt>{account.cancelAtPeriodEnd ? 'Termina em' : 'Próxima renovação'}</dt><dd>{formatDate(account.periodEnd)}</dd></>)}
              {account.pendingPlan && (<><dt>Troca agendada</dt><dd>Plano {PLAN_LABEL[account.pendingPlan] ?? account.pendingPlan} a partir de {formatDate(account.periodEnd)}</dd></>)}
              {account.subscriptionRequested && (<><dt>Pedido de assinatura</dt><dd>Enviado; aguardando a ativação</dd></>)}
              <dt>Responsável</dt><dd>{responsible ? `${responsible.name}${account.responsible ? ' (você)' : ''}` : '—'}</dd>
            </dl>
            <p className="subtle" style={{ marginTop: 12 }}>O plano e a assinatura são da conta e valem para todas as clínicas dela.</p>
            {planRequired && (
              <p className="muted" style={{ marginTop: 8 }}>
                {account.responsible ? 'Escolha o plano para começar o teste grátis.' : 'Quem responde pela assinatura escolhe o plano.'}{' '}
                Até lá, nada é gravado nas clínicas.
              </p>
            )}
            {account.billingStatus === 'suspended' && !planRequired && (
              <p className="muted" style={{ marginTop: 8 }}>
                A conta está em somente leitura. Nenhum dado foi apagado: a consulta, o suporte e a exportação de cada clínica continuam disponíveis.
              </p>
            )}
            <div className="row wrap" style={{ marginTop: 12 }}>
              {planRequired
                ? account.responsible && <Link className="btn btn-sm btn-primary" to="/workspace/plano">Escolher o plano</Link>
                : account.billingStatus !== 'active' && account.responsible && !account.subscriptionRequested
                  ? <Link className="btn btn-sm btn-primary" to="/workspace/plano">Assinar agora</Link>
                  : <Link className="btn btn-sm" to="/workspace/plano">Plano e assinatura</Link>}
              {clinics[0] && <Link className="btn btn-sm btn-ghost" to={`/workspace/clinicas/${clinics[0].id}/exportar`}>Exportar os dados</Link>}
            </div>
          </Card>
          <Card title={`Masters (${masters.length})`} actions={<Link to="/workspace/masters">Gerenciar</Link>}>
            <div className="mini-list">
              {masters.map((m) => (
                <div key={m.userId}>
                  {m.name}{m.userId === me?.user.id ? ' (você)' : ''}
                  <small>{m.responsible ? 'Responsável pela assinatura' : 'Master'} · {m.email}</small>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
      {adding && (
        <NewClinicModal accountId={accountId} extra={extraClinic} unitPriceCents={account.additionalClinicPriceCents}
          onClose={() => setAdding(false)}
          onCreated={async (name) => { setAdding(false); await reload(); toast.show(`Clínica ${name} criada`); }} />
      )}
    </>
  );
}

/**
 * Nova clínica na conta. Nasce vazia: o Master convida a equipe e, se for atender nela, define a própria função.
 * Clínica além das incluídas no plano (`extra`) tem valor mensal próprio: a tela mostra o valor e pede a
 * confirmação antes de criar.
 */
function NewClinicModal({ accountId, extra, unitPriceCents, onClose, onCreated }: {
  accountId: string; extra: boolean; unitPriceCents: number | null; onClose: () => void; onCreated: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await post(`/workspace/accounts/${accountId}/clinics`, { name, ...(extra ? { acceptExtraCost: accept } : {}) });
      onCreated(name.trim());
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal title="Nova clínica" onClose={onClose} closeOnBackdrop={false}>
      <form className="stack" onSubmit={submit}>
        <Field label="Nome da clínica" hint="Aparece no menu, na agenda e nos documentos exportados.">
          <Input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />
        </Field>
        <p className="subtle">
          Os dados de cada clínica ficam isolados: pacientes e prontuários de uma não aparecem na outra. Depois de criar,
          libere o acesso das pessoas em Usuários e acessos.
        </p>
        {extra && (
          <>
            <div className="alert info" role="note">
              <span>
                <strong>Esta é uma clínica adicional.</strong> O plano inclui uma clínica; cada adicional tem valor mensal próprio:{' '}
                {unitPriceCents === null
                  ? 'o valor é sob consulta, e a equipe do Fichaclin informa antes de qualquer cobrança.'
                  : `${formatPrice(unitPriceCents)} por mês.`}{' '}
                No meio do ciclo, entra só o proporcional aos dias que faltam.
              </span>
            </div>
            <label className="check">
              <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} required />
              <span>Entendi que esta clínica aumenta o valor mensal da assinatura.</span>
            </label>
          </>
        )}
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Criando…">Criar clínica</Button>
        </div>
      </form>
    </Modal>
  );
}
