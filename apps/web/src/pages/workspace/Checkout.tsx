import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { formatDate, formatDateTime, PLAN_LABEL } from '../../lib/format';
import { isValidDocument } from '../../lib/mask';
import { tokenizeCard, usePaymentsConfig, type CardForm } from '../../lib/payments';
import { formatPrice, planFromSearch, usePlanCatalog } from '../../lib/plans';
import { useSession } from '../../lib/session';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { BillingProfileFields, CardFields, emptyCard, useBankChallenge, type BillingProfile } from '../../components/Billing';
import { Button, Card, ErrorAlert, PageHead, Skeleton, useToast, usePageTitle } from '../../components/ui';

interface SubInfo {
  plan: string | null;
  billingStatus: 'trial' | 'active' | 'suspended';
  suspensionReason: string | null;
  trialEndsAt: string | null;
  responsible: boolean;
  clinics: number;
  includedClinics: number;
}
interface BillingInfo { profile: BillingProfile | null; suggestion: BillingProfile | null }
type Done =
  | { status: 'active'; plan: string }
  | { status: 'scheduled'; plan: string; firstChargeAt: string | null }
  | { status: 'pending'; plan: string };

const blankProfile = (): BillingProfile => ({ name: '', document: '', email: '', phone: '', address: {} });

/**
 * Workspace · Assinar o plano (`/workspace/plano/assinar?plano=…`): plano → dados do titular → cartão de crédito.
 * O cartão é verificado na hora (verificação sem cobrança ou autenticação do banco). Em teste grátis, a primeira
 * cobrança é no fim do teste; fora dele, a primeira mensalidade é cobrada agora. Depois, todo mês, automaticamente.
 */
export function WorkspaceCheckoutPage() {
  usePageTitle('Assinar o plano');
  const { accountId, overview, reload } = useWorkspace();
  const { refresh } = useSession();
  const { catalog, error: catalogError } = usePlanCatalog();
  const { config, error: configError } = usePaymentsConfig();
  const { search } = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const plan = planFromSearch(search);
  const base = `/workspace/accounts/${accountId}`;
  const { send, dialog } = useBankChallenge(base);
  const [sub, setSub] = useState<SubInfo | null>(null);
  const [profile, setProfile] = useState<BillingProfile | null>(null);
  const [card, setCard] = useState<CardForm>(emptyCard);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([api<SubInfo>(`${base}/subscription`), api<BillingInfo>(`${base}/billing`)])
      .then(([s, b]) => {
        if (!alive) return;
        setSub(s);
        const p = b.profile ?? b.suggestion;
        setProfile(p ? { ...blankProfile(), ...p, address: { ...(p.address ?? {}) } } : blankProfile());
      })
      .catch((err) => alive && setLoadError(err));
    return () => { alive = false; };
  }, [base]);

  if (!plan) return <Navigate to="/workspace/plano" replace />;
  if (overview.clinics.length === 0) return <Navigate to={`/workspace/clinica/cadastro?plano=${plan}&modo=assinar`} replace />;
  const failed = catalogError ?? configError ?? loadError;
  if (failed) return <ErrorAlert error={failed} />;
  if (!catalog || !sub || !profile || !config) return <Skeleton lines={10} />;
  // Só quem responde pela assinatura assina; conta já ativa, ou suspensa por falta de pagamento, resolve na tela do plano.
  if (!sub.responsible || sub.billingStatus === 'active' || sub.suspensionReason === 'nonpayment') return <Navigate to="/workspace/plano" replace />;

  const planPrice = catalog.plans.find((p) => p.key === plan)?.monthlyPriceCents ?? 0;
  const extra = Math.max(0, sub.clinics - sub.includedClinics);
  const extraUnit = catalog.additionalClinicPriceCents;
  const total = planPrice + (extraUnit ?? 0) * extra;
  const inTrial = sub.billingStatus === 'trial' && sub.trialEndsAt !== null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isValidDocument(profile!.document)) return setError(new Error('CPF ou CNPJ do titular inválido. Confira os números.'));
    setBusy(true);
    try {
      const t = await tokenizeCard(config!, card);
      const r = await send<Done>(`${base}/checkout`, { plan, profile, card: { token: t.token, holderName: t.holderName } });
      await Promise.all([reload(), refresh()]);
      if (r.status === 'scheduled') toast.show(`Assinatura do plano ${PLAN_LABEL[plan!]} confirmada. Primeira cobrança em ${formatDate(r.firstChargeAt)}`);
      else if (r.status === 'pending') toast.show('Pagamento em processamento. A assinatura ativa assim que o banco confirmar');
      else toast.show(`Pagamento aprovado. Assinatura do plano ${PLAN_LABEL[plan!]} ativa`);
      navigate('/workspace/plano', { replace: true });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead crumb={<Link to="/workspace/plano">Plano e assinatura</Link>} title={`Assinar o plano ${PLAN_LABEL[plan]}`}
        subtitle="Pagamento no cartão de crédito, com cobrança automática todo mês. Cancele quando quiser." />
      <form className="stack checkout" style={{ gap: 20, maxWidth: 880 }} onSubmit={submit}>
        <ol className="checkout-steps" aria-label="Etapas da assinatura">
          <li>Plano</li><li>Dados do titular</li><li>Cartão</li>
        </ol>
        <Card title="1. Plano">
          <dl className="kv">
            <dt>Plano</dt>
            <dd>{PLAN_LABEL[plan]} · {formatPrice(planPrice)} por mês <Link to="/workspace/plano" className="subtle">(trocar)</Link></dd>
            {extra > 0 && (
              <>
                <dt>Unidades adicionais</dt>
                <dd>{extra} × {extraUnit === null ? 'valor a combinar' : `${formatPrice(extraUnit)} por mês`}</dd>
              </>
            )}
            <dt>Total mensal</dt>
            <dd><strong>{formatPrice(total)}</strong></dd>
            <dt>Cobrança</dt>
            <dd>
              {inTrial
                ? <>Nada é cobrado agora: o cartão só é verificado. A primeira cobrança é no fim do teste grátis, em <strong>{formatDateTime(sub.trialEndsAt)}</strong>. Depois, todo mês, automaticamente.</>
                : <>A primeira mensalidade é cobrada <strong>hoje</strong>. Depois, todo mês no mesmo dia, automaticamente.</>}
            </dd>
          </dl>
        </Card>
        <Card title="2. Dados do titular">
          <BillingProfileFields p={profile} onChange={setProfile} />
        </Card>
        <Card title="3. Cartão de crédito">
          <CardFields value={card} onChange={setCard} config={config} />
        </Card>
        <ErrorAlert error={error} />
        <div className="row wrap" style={{ justifyContent: 'flex-end' }}>
          <Link className="btn" to="/workspace/plano">Voltar</Link>
          <Button type="submit" variant="primary" icon="lock" busy={busy} busyLabel={inTrial ? 'Verificando o cartão…' : 'Processando o pagamento…'}>
            {inTrial ? 'Confirmar a assinatura' : `Pagar ${formatPrice(total)} e assinar`}
          </Button>
        </div>
      </form>
      {dialog}
    </>
  );
}
