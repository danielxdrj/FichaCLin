import { useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate, useOutletContext } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { lastAccount, rememberAccount } from '../lib/area';
import { Icon } from './Icon';
import { Shell } from './Shell';
import { ErrorAlert, Skeleton } from './ui';

export interface WorkspaceClinic {
  id: string; name: string; city: string | null; requireMfa: boolean; createdAt: string;
  activePeople: number; pendingInvitations: number;
  /** Função de quem está vendo nesta clínica (null = administra, mas não atende nela). */
  myRole: string | null;
  /** Razão social, CNPJ, telefone e cidade preenchidos (a 1ª clínica nasce só com o nome). */
  profileComplete: boolean;
}
export interface WorkspaceMaster { userId: string; name: string; email: string; mfaEnabled: boolean; since: string; responsible: boolean }
export interface WorkspaceOverview {
  account: {
    id: string; name: string; plan: string | null; billingStatus: 'trial' | 'active' | 'suspended';
    suspensionReason: 'trial_expired' | 'plan_required' | 'canceled' | 'nonpayment' | 'manual' | null; trialEndsAt: string | null; trialDaysLeft: number | null;
    /** Recursos extras do plano da conta (valem para todas as clínicas dela). */
    features: string[];
    /** Quem está vendo é o responsável pela assinatura. */
    responsible: boolean;
    /** Conta em teste vigente ou ativa: suspensa não cria nem amplia acessos. */
    writable: boolean;
    /** Assinatura ativa: fim do ciclo mensal, troca de plano agendada e cancelamento pedido. */
    /** Início do período pago (no futuro = assinou durante o teste; é a data da primeira cobrança). */
    periodStart: string | null;
    periodEnd: string | null;
    pendingPlan: string | null;
    cancelAtPeriodEnd: boolean;
    /** Forma de cobrança: cartão (automática) ou manual (contas antigas, ativadas pela equipe). */
    collection: 'card' | 'manual';
    /** Há fatura recusada (à espera de nova tentativa ou já não paga): pede a troca do cartão. */
    paymentFailed: boolean;
    /** Clínicas incluídas no plano e valor mensal de cada adicional (null = sob consulta). */
    includedClinics: number;
    additionalClinicPriceCents: number | null;
    /** Dados da clínica (a empresa) completos: CNPJ, contatos, endereço e responsável técnico. */
    clinicComplete: boolean;
  };
  clinics: WorkspaceClinic[];
  masters: WorkspaceMaster[];
}
export interface WorkspaceCtx { accountId: string; overview: WorkspaceOverview; reload: () => Promise<void> }

/** Conta aberta no Workspace e a visão geral dela (já carregada pela estrutura). */
export const useWorkspace = () => useOutletContext<WorkspaceCtx>();

/**
 * Workspace: a gestão da CONTA (quem contratou) e de cada clínica dela, sem entrar no consultório. Só Masters
 * chegam aqui; a API confere de novo em cada chamada. Quem administra mais de uma conta troca entre elas pelo menu.
 */
export function WorkspaceLayout() {
  const { me } = useSession();
  const navigate = useNavigate();
  const accounts = me?.masterOf ?? [];
  const [accountId, setAccountId] = useState(() => {
    const saved = lastAccount();
    return (
      accounts.find((a) => a.accountId === saved)?.accountId ??
      accounts.find((a) => a.accountId === me?.current?.accountId)?.accountId ??
      accounts[0]?.accountId ?? ''
    );
  });
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [error, setError] = useState<unknown>(null);

  const reload = useCallback(async () => {
    if (!accountId) return;
    try {
      setOverview(await api<WorkspaceOverview>(`/workspace/accounts/${accountId}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [accountId]);
  useEffect(() => {
    setOverview(null);
    reload();
  }, [reload]);

  // A pessoa deixou de ser Master da conta aberta (saiu ou foi tirada): passa para outra que ela administre.
  const stillMaster = accounts.some((a) => a.accountId === accountId);
  useEffect(() => {
    if (!stillMaster && accounts[0]) setAccountId(accounts[0].accountId);
  }, [stillMaster, accounts]);

  // Conta antiga, criada antes do cadastro da clínica no plano: os dados da clínica ficam como aviso até completar.
  const { pathname } = useLocation();
  const loaded = overview?.account.id === accountId ? overview : null;
  const clinicIncomplete = Boolean(loaded && loaded.clinics.length > 0 && !loaded.account.clinicComplete && loaded.account.writable);
  // Conta nova: ainda sem unidade (a clínica é cadastrada ao escolher o plano).
  const noUnit = Boolean(loaded && loaded.clinics.length === 0);

  const current = accounts.find((a) => a.accountId === accountId);
  if (!me || !current) return null;

  function openAccount(id: string) {
    rememberAccount(id);
    setAccountId(id);
    navigate('/workspace');
  }

  const acc = overview?.account;
  const suspended = acc?.billingStatus === 'suspended';
  const trialEnded = suspended && acc?.suspensionReason === 'trial_expired';
  // Conta que ainda não escolheu o plano: nada é gravado até o responsável pela assinatura escolher.
  const planRequired = suspended && acc?.suspensionReason === 'plan_required';
  const canceled = suspended && acc?.suspensionReason === 'canceled';
  const nonpayment = suspended && acc?.suspensionReason === 'nonpayment';
  const days = acc?.trialDaysLeft ?? null;
  const trialEnding = acc?.billingStatus === 'trial' && days !== null && days <= 2;
  const trialText = trialEnded ? 'Teste encerrado'
    : days === null ? 'Teste grátis'
    : days === 0 ? 'Teste termina hoje'
    : `Teste grátis · ${days} ${days === 1 ? 'dia' : 'dias'}`;
  const trialPill = acc && (acc.billingStatus === 'trial' || trialEnded) && (
    <NavLink to="/workspace/plano" className={`trial-pill${trialEnded ? ' ended' : trialEnding ? ' ending' : ''}`}>
      <Icon name="clock" size={14} /> <span className="trial-text">{trialText}</span>
    </NavLink>
  );

  return (
    <Shell area="workspace"
      brand={{
        name: current.name, subtitle: 'Workspace', home: '/workspace',
        mark: <div className="clinic-mark workspace-mark" aria-hidden="true"><Icon name="grid" size={18} /></div>,
      }}
      nav={[
        { to: '/workspace', icon: 'home', label: 'Visão geral', end: true },
        { to: '/workspace/clinica', icon: 'briefcase', label: 'Dados da clínica' },
        { to: '/workspace/unidades', icon: 'clipboard', label: 'Unidades' },
        { to: '/workspace/pessoas', icon: 'users', label: 'Usuários e acessos' },
        { to: '/workspace/masters', icon: 'key', label: 'Masters' },
        { to: '/workspace/plano', icon: 'card', label: 'Plano e assinatura' },
      ]}
      personal={[
        { to: '/workspace/conta', icon: 'user', label: 'Minha conta' },
        { to: '/workspace/conta/aparencia', icon: 'palette', label: 'Aparência' },
      ]}
      actions={accounts.length > 1
        ? accounts.filter((a) => a.accountId !== accountId)
          .map((a) => ({ icon: 'swap', label: `Trocar para a clínica ${a.name}`, onClick: () => openAccount(a.accountId) }))
        // Com uma conta só não há o que trocar: o lugar vira o atalho para cadastrar mais uma clínica.
        : acc?.writable ? [{ icon: 'plus', label: 'Cadastrar unidade', onClick: () => navigate('/workspace/unidades/nova') }] : []}
      user={{
        name: me.user.name, detail: me.user.email,
        role: `${current.responsible ? 'Master responsável pela assinatura' : 'Master'} · ${current.name}`,
      }}
      pill={trialPill}
      notices={<>
        {planRequired && (
          <div className="notice-bar warning" role="status">
            <Icon name="info" size={16} />
            <span><strong>Escolha o seu plano.</strong>{' '}
              {!acc?.responsible ? 'Quem responde pela assinatura escolhe o plano; até lá, nada é gravado nas unidades.'
                : noUnit ? 'Teste grátis ou assine direto: em seguida, você cadastra a clínica.'
                : 'O teste grátis começa quando você escolher; até lá, nada é gravado nas unidades.'}</span>
            {acc?.responsible && pathname !== '/workspace/plano' && <><span className="spacer" /><NavLink to="/workspace/plano">Escolher o plano</NavLink></>}
          </div>
        )}
        {trialEnded && (
          <div className="notice-bar danger" role="alert">
            <Icon name="lock" size={16} />
            <span><strong>O período de teste terminou.</strong> Os dados continuam disponíveis para consulta e exportação; novos acessos ficam bloqueados.</span>
            {acc?.responsible && <><span className="spacer" /><NavLink to="/workspace/plano">Assinar</NavLink></>}
          </div>
        )}
        {canceled && (
          <div className="notice-bar danger" role="alert">
            <Icon name="lock" size={16} />
            <span><strong>A assinatura foi cancelada.</strong> Os dados continuam disponíveis para consulta e exportação.</span>
            {acc?.responsible && <><span className="spacer" /><NavLink to="/workspace/plano">Assinar de novo</NavLink></>}
          </div>
        )}
        {nonpayment && (
          <div className="notice-bar danger" role="alert">
            <Icon name="lock" size={16} />
            <span><strong>Conta suspensa por falta de pagamento.</strong> As unidades ficam em somente leitura; tirar acessos continua possível.
              {acc?.responsible ? ' Troque o cartão para regularizar na hora.' : ' Quem responde pela assinatura regulariza.'}</span>
            {acc?.responsible && pathname !== '/workspace/plano' && <><span className="spacer" /><NavLink to="/workspace/plano">Trocar o cartão</NavLink></>}
          </div>
        )}
        {suspended && !trialEnded && !planRequired && !canceled && !nonpayment && (
          <div className="notice-bar danger" role="alert">
            <Icon name="lock" size={16} />
            <span><strong>Conta suspensa.</strong> As unidades ficam em somente leitura; tirar acessos continua possível.</span>
          </div>
        )}
        {!suspended && acc?.paymentFailed && (
          <div className="notice-bar warning" role="alert">
            <Icon name="alert" size={16} />
            <span><strong>Pagamento recusado.</strong>{' '}
              {acc.responsible ? 'Uma nova tentativa é feita automaticamente; para pagar agora, troque o cartão.' : 'Avise quem responde pela assinatura.'}</span>
            {acc.responsible && pathname !== '/workspace/plano' && <><span className="spacer" /><NavLink to="/workspace/plano">Trocar o cartão</NavLink></>}
          </div>
        )}
        {trialEnding && (
          <div className="notice-bar warning" role="status">
            <Icon name="clock" size={16} />
            <span><strong>{days === 0 ? 'O teste grátis termina hoje.' : `Faltam ${days} ${days === 1 ? 'dia' : 'dias'} de teste grátis.`}</strong>{' '}
              Depois disso, os dados ficam disponíveis só para consulta e exportação.</span>
          </div>
        )}
        {clinicIncomplete && pathname !== '/workspace/clinica' && (
          <div className="notice-bar" role="note">
            <Icon name="briefcase" size={16} />
            <span><strong>Complete os dados da clínica.</strong> CNPJ, telefone, endereço e responsável técnico aparecem nos documentos exportados.</span>
            <span className="spacer" />
            <NavLink to="/workspace/clinica">Completar</NavLink>
          </div>
        )}
        {!me.mfa.enabled && !suspended && (
          <div className="notice-bar" role="note">
            <Icon name="shield" size={16} />
            <span>Você administra a conta inteira: proteja o seu acesso com a verificação em duas etapas.</span>
            <span className="spacer" />
            <NavLink to="/workspace/conta/seguranca">Ativar</NavLink>
          </div>
        )}
      </>}>
      {error ? <ErrorAlert error={error} />
        : !overview || overview.account.id !== accountId ? <Skeleton lines={8} />
        : <Outlet context={{ accountId, overview, reload } satisfies WorkspaceCtx} />}
    </Shell>
  );
}
