import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { post } from '../../lib/api';
import { rememberArea } from '../../lib/area';
import { formatDate, formatDateTime, PLAN_LABEL, roleLabel } from '../../lib/format';
import { useSession } from '../../lib/session';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { Button, Card, PageHead, Status, useToast } from '../../components/ui';
import { useClinicCreation } from './NewClinic';

/**
 * Workspace · Visão geral: as clínicas da conta, a situação da assinatura e quem administra.
 * Daqui o Master abre a gestão de cada clínica, entra no Sistema de uma em que atende, ou define a própria função
 * para passar a atender.
 */
export function WorkspaceOverviewPage() {
  const { overview } = useWorkspace();
  const { me, refresh } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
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
      : account.suspensionReason === 'nonpayment' ? ['bad', 'Suspensa por falta de pagamento (somente leitura)']
      : ['bad', 'Suspensa (somente leitura)'],
  };
  const [tone, text] = status[account.billingStatus];
  const responsible = masters.find((m) => m.responsible);
  const { allowed: canAddClinic, reason: cannotAddClinic } = useClinicCreation();

  async function openClinic(clinicId: string) {
    setOpening(clinicId);
    try {
      await post('/auth/select-clinic', { clinicId });
      rememberArea('sistema');
      await refresh();
      navigate('/');
    } catch (err) {
      toast.show(err instanceof Error ? err.message : 'Não foi possível abrir a unidade.', 'error');
      setOpening(null);
    }
  }

  return (
    <>
      <PageHead title="Visão geral" subtitle={`${account.name}: as unidades, as pessoas e a assinatura num só lugar.`} />
      <div className="grid-2">
        <Card title={`Unidades (${clinics.length})`} bodyClass=""
          actions={account.writable && (canAddClinic
            ? <Link className="btn btn-sm btn-primary" to="/workspace/unidades/nova">Cadastrar unidade</Link>
            : <Button variant="primary" size="sm" icon="plus" disabled>Cadastrar unidade</Button>)}>
          <div className="table-wrap">
            <table className="table" aria-label="Unidades da clínica">
              <thead><tr><th>Unidade</th><th>Equipe</th><th>Você nesta unidade</th><th><span className="sr-only">Ações</span></th></tr></thead>
              <tbody>
                {clinics.length === 0 && (
                  <tr><td colSpan={4} className="subtle">
                    Nenhuma unidade ainda. {planRequired && account.responsible
                      ? <><Link to="/workspace/plano">Escolha o plano</Link> e cadastre a clínica: a primeira unidade nasce com os dados dela.</>
                      : 'A primeira unidade nasce no cadastro da clínica.'}
                  </td></tr>
                )}
                {clinics.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link className="primary" to={`/workspace/unidades/${c.id}`} title={`Administrar ${c.name}`}>{c.name}</Link>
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
            <p className="subtle panel-pad">{cannotAddClinic}</p>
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
              {account.periodStart && new Date(account.periodStart).getTime() > Date.now() && !account.cancelAtPeriodEnd
                ? (<><dt>Primeira cobrança</dt><dd>{formatDate(account.periodStart)}, no fim do teste grátis</dd></>)
                : account.periodEnd && (<><dt>{account.cancelAtPeriodEnd ? 'Termina em' : 'Próxima renovação'}</dt><dd>{formatDate(account.periodEnd)}</dd></>)}
              {account.pendingPlan && (<><dt>Troca agendada</dt><dd>Plano {PLAN_LABEL[account.pendingPlan] ?? account.pendingPlan} a partir de {formatDate(account.periodEnd)}</dd></>)}
              {account.paymentFailed && (<><dt>Pagamento</dt><dd><Status tone="warn">Recusado: troque o cartão</Status></dd></>)}
              <dt>Responsável</dt><dd>{responsible ? `${responsible.name}${account.responsible ? ' (você)' : ''}` : '—'}</dd>
            </dl>
            <p className="subtle" style={{ marginTop: 12 }}>O plano e a assinatura são da conta e valem para todas as unidades.</p>
            {planRequired && (
              <p className="muted" style={{ marginTop: 8 }}>
                {account.responsible ? 'Escolha o plano para começar o teste grátis.' : 'Quem responde pela assinatura escolhe o plano.'}{' '}
                Até lá, nada é gravado nas unidades.
              </p>
            )}
            {account.billingStatus === 'suspended' && !planRequired && (
              <p className="muted" style={{ marginTop: 8 }}>
                A conta está em somente leitura. Nenhum dado foi apagado: a consulta, o suporte e a exportação de cada unidade continuam disponíveis.
              </p>
            )}
            <div className="row wrap" style={{ marginTop: 12 }}>
              {planRequired
                ? account.responsible && <Link className="btn btn-sm btn-primary" to="/workspace/plano">Escolher o plano</Link>
                : account.billingStatus !== 'active' && account.suspensionReason !== 'nonpayment' && account.responsible
                  ? <Link className="btn btn-sm btn-primary" to="/workspace/plano">Assinar agora</Link>
                  : <Link className="btn btn-sm" to="/workspace/plano">Plano e assinatura</Link>}
              {clinics[0] && <Link className="btn btn-sm btn-ghost" to={`/workspace/unidades/${clinics[0].id}/exportar`}>Exportar os dados</Link>}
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
    </>
  );
}
