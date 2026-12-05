import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, post, put } from '../../lib/api';
import { formatDate, formatDateTime, PLAN_LABEL } from '../../lib/format';
import { formatPrice, planFromSearch, usePlanCatalog, type PlanCatalog, type PlanKey } from '../../lib/plans';
import { useSession } from '../../lib/session';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { addressLine, BillingProfileFields, CardFields, emptyCard, formatDocument, useBankChallenge, type BillingProfile } from '../../components/Billing';
import { isValidDocument } from '../../lib/mask';
import { BRAND_LABEL, tokenizeCard, usePaymentsConfig, type CardForm } from '../../lib/payments';
import { Icon } from '../../components/Icon';
import { Button, Card, ConfirmDialog, ErrorAlert, Field, Modal, PageHead, PasswordInput, Skeleton, Textarea, useToast } from '../../components/ui';

interface BillingEvent {
  id: number; kind: string; plan: string | null; amountCents: number | null; periodStart: string | null; periodEnd: string | null;
  details: Record<string, any>; createdAt: string; createdByName: string | null;
}
/** Situação da assinatura da conta (GET /api/workspace/accounts/:id/subscription). */
interface Subscription {
  plan: string | null;
  billingStatus: 'trial' | 'active' | 'suspended';
  suspensionReason: string | null;
  trialEndsAt: string | null;
  trialDaysLeft: number | null;
  responsible: boolean;
  /** Ciclo mensal da assinatura ativa. */
  period: { start: string; end: string } | null;
  /** Plano menor agendado para o ciclo seguinte. */
  pendingPlan: string | null;
  cancelAtPeriodEnd: boolean;
  clinics: number;
  includedClinics: number;
  /** `complete: false` = há clínica adicional com valor a combinar. */
  monthly: { planCents: number; extraClinics: number; extraClinicUnitCents: number | null; totalCents: number; complete: boolean } | null;
  events: BillingEvent[];
}

interface Invoice {
  id: string; number: number; kind: string; plan: string | null; description: string; amountCents: number;
  status: 'open' | 'paid' | 'failed' | 'uncollectible' | 'void'; dueAt: string; paidAt: string | null; attempts: number;
  nextAttemptAt: string | null; lastError: string | null; periodStart: string | null; periodEnd: string | null;
}
/** Forma de pagamento, dados de cobrança e faturas (GET /api/workspace/accounts/:id/billing). */
interface Billing {
  collection: 'card' | 'manual';
  retryDays: number[];
  profile: BillingProfile | null;
  suggestion: BillingProfile | null;
  card: { brand: string; last4: string; expMonth: number; expYear: number; holderName: string; since: string } | null;
  invoices: Invoice[];
}

const label = (plan: string | null | undefined) => (plan ? PLAN_LABEL[plan] ?? plan : '');
const clinicsText = (n: number) => `${n} ${n === 1 ? 'unidade adicional' : 'unidades adicionais'}`;

/** O que cada linha do histórico conta, em linguagem simples. */
function describeEvent(e: BillingEvent): { text: string; note?: string; value: string } {
  const value = e.amountCents !== null ? formatPrice(e.amountCents) : '—';
  const pending = e.amountCents !== null ? formatPrice(e.amountCents) : 'A combinar';
  const extra = Number(e.details?.extraClinics) || 0;
  switch (e.kind) {
    case 'subscription_requested': return { text: `Pedido de assinatura do plano ${label(e.plan)}`, value };
    case 'subscription_activated': return { text: `Assinatura ativada no plano ${label(e.plan)}`, value };
    case 'cycle_charge': return {
      text: `Mensalidade do plano ${label(e.plan)}`,
      note: `${formatDate(e.periodStart)} a ${formatDate(e.periodEnd)}${extra ? ` · ${clinicsText(extra)}${e.details?.extraClinicUnitCents == null ? ', valor a combinar' : ''}` : ''}`,
      value,
    };
    case 'plan_changed': return { text: `Plano alterado para ${label(e.plan)} durante o teste`, value };
    case 'plan_upgraded': return { text: `Mudança para o plano ${label(e.plan)}`, note: 'Proporcional aos dias que faltavam no ciclo', value: pending };
    case 'plan_downgrade_scheduled': return { text: `Mudança para o plano ${label(e.plan)} agendada`, note: `Vale a partir de ${formatDate(e.periodStart)}`, value };
    case 'plan_downgrade_canceled': return { text: 'Mudança de plano agendada desfeita', value };
    case 'plan_downgraded': return { text: `Plano alterado para ${label(e.plan)} na virada do ciclo`, value };
    case 'clinic_added': return { text: 'Unidade adicional criada', note: 'Proporcional aos dias que faltavam no ciclo', value: pending };
    case 'cancel_requested': return { text: 'Cancelamento pedido', note: `Assinatura ativa até ${formatDate(e.periodEnd)}`, value };
    case 'cancel_undone': return { text: 'Cancelamento desfeito', value };
    case 'canceled': return { text: 'Assinatura encerrada', value };
    case 'payment_recorded': return { text: 'Pagamento recebido', note: e.details?.reference ? String(e.details.reference) : undefined, value };
    case 'payment_method_changed': return { text: `Cartão cadastrado: ${BRAND_LABEL[e.details?.brand] ?? 'cartão'} final ${e.details?.last4 ?? ''}`, value };
    case 'payment_succeeded': return { text: 'Pagamento aprovado no cartão', note: e.details?.description ? `Fatura ${e.details.invoice}: ${e.details.description}` : undefined, value };
    case 'payment_failed': return { text: 'Pagamento recusado', note: [e.details?.invoice && `Fatura ${e.details.invoice}`, e.details?.reason].filter(Boolean).join(' · ') || undefined, value };
    case 'suspended_nonpayment': return { text: 'Conta suspensa por falta de pagamento', note: 'Somente leitura até o pagamento', value };
    case 'reactivated': return { text: 'Pagamento regularizado: conta reativada', value };
    default: return { text: e.kind, value };
  }
}

/**
 * Workspace · Plano e assinatura.
 * - Sem plano: "Escolha o seu plano" (testar 7 dias grátis ou assinar agora).
 * - Em teste: assinar agora ou trocar de plano (a troca é livre e não reinicia o teste).
 * - Assinatura ativa: valor mensal, renovação, troca de plano (para o maior vale na hora, com o proporcional; para
 *   o menor, no ciclo seguinte) e cancelamento (vale até o fim do período pago).
 * Cada cartão abre com um clique e mostra, item por item, o que o plano inclui. Quem já tem plano vê no outro
 * cartão "Migrar para este plano"; na ida para o plano menor a confirmação pergunta o motivo (opcional).
 * "Assinar" leva ao pagamento no cartão (/workspace/plano/assinar). Com a assinatura no cartão, a página mostra a
 * forma de pagamento (trocar o cartão), os dados de cobrança e as faturas. As mudanças são de quem responde pela
 * assinatura; os outros Masters só consultam.
 */
export function WorkspacePlanPage() {
  const { accountId, overview, reload } = useWorkspace();
  const { me, refresh } = useSession();
  const { catalog, error: catalogError } = usePlanCatalog();
  const { search } = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const [sub, setSub] = useState<Subscription | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [changing, setChanging] = useState<PlanKey | null>(null);
  const [why, setWhy] = useState<{ reason: string; note: string }>({ reason: '', note: '' });
  // Cartões abertos (com o detalhe de cada item à mostra).
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [canceling, setCanceling] = useState(false);
  const [billing, setBilling] = useState<Billing | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const base = `/workspace/accounts/${accountId}`;

  const load = useCallback(async () => {
    try {
      const [s1, b1] = await Promise.all([api<Subscription>(`${base}/subscription`), api<Billing>(`${base}/billing`)]);
      setSub(s1);
      setBilling(b1);
      setLoadError(null);
    } catch (err) {
      setLoadError(err);
    }
  }, [base]);
  useEffect(() => {
    setSub(null);
    setBilling(null);
    load();
  }, [load]);

  // Botão "Assinar" do site: chega com ?plano=…&assinar=1. Conta sem unidade vai primeiro ao cadastro da
  // clínica; as demais, direto ao pagamento.
  const asked = useRef(false);
  const noUnit = overview.clinics.length === 0;
  useEffect(() => {
    if (!sub || asked.current) return;
    const plan = planFromSearch(search);
    if (!plan || new URLSearchParams(search).get('assinar') !== '1') return;
    asked.current = true;
    if (!sub.responsible || sub.billingStatus === 'active' || sub.suspensionReason === 'nonpayment') return;
    if (noUnit) navigate(`/workspace/clinica/cadastro?plano=${plan}&modo=assinar`, { replace: true });
    else navigate(`/workspace/plano/assinar?plano=${plan}`, { replace: true });
  }, [sub, search, noUnit, navigate]);

  if (!catalog || !sub || !billing) {
    const failed = catalogError ?? loadError;
    return failed ? <ErrorAlert error={failed} /> : <Skeleton lines={8} />;
  }

  const { masters, clinics } = overview;
  const responsibleName = masters.find((m) => m.responsible)?.name;
  const support = clinics[0] ? `/workspace/unidades/${clinics[0].id}/suporte` : null;
  const pending = sub.suspensionReason === 'plan_required';
  const inTrial = sub.billingStatus === 'trial';
  const active = sub.billingStatus === 'active';
  const ended = sub.billingStatus === 'suspended' && (sub.suspensionReason === 'trial_expired' || sub.suspensionReason === 'canceled');
  const nonpayment = sub.billingStatus === 'suspended' && sub.suspensionReason === 'nonpayment';
  const blocked = sub.billingStatus === 'suspended' && !pending && !ended && !nonpayment;
  const failedInvoice = billing.invoices.find((i) => i.status === 'failed');
  const canChangeCard = sub.responsible && (active || nonpayment);
  const checkout = (key: PlanKey) => navigate(`/workspace/plano/assinar?plano=${key}`);
  const suggested = pending ? planFromSearch(search) : null;
  const price = (key: string | null) => catalog.plans.find((p) => p.key === key)?.monthlyPriceCents ?? 0;
  const days = sub.trialDaysLeft;
  const trialText = days === 0 ? 'termina hoje' : `faltam ${days} ${days === 1 ? 'dia' : 'dias'}`;
  // Recursos que diferenciam os planos: a lista é a do plano mais completo.
  const extras = catalog.plans.reduce((all, p) => (p.features.length > all.length ? p.features : all), catalog.plans[0]?.features ?? []);

  async function run(key: string, action: () => Promise<string | null>) {
    setError(null);
    setBusy(key);
    try {
      const message = await action();
      await Promise.all([load(), reload(), refresh()]);
      toast.show(message);
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setBusy(null);
    }
  }

  // Sem plano: escolher inicia o teste grátis (uma vez por conta).
  const startTrial = (plan: PlanKey) => run(`trial:${plan}`, async () => {
    await post(`${base}/plan`, { plan });
    return `Teste grátis do plano ${label(plan)} iniciado`;
  }).then((ok) => { if (ok) navigate('/workspace'); });

  const askChange = (plan: PlanKey) => { setWhy({ reason: '', note: '' }); setChanging(plan); };
  const changePlan = (plan: PlanKey) => run(`plan:${plan}`, async () => {
    // O motivo só acompanha a ida para o plano menor, e só se a pessoa respondeu.
    const reason = price(plan) < price(sub!.plan) ? { ...(why.reason ? { reason: why.reason } : {}), ...(why.note.trim() ? { reasonNote: why.note.trim() } : {}) } : {};
    const r = await post<{ effect: 'immediate' | 'next_cycle' | 'kept'; amountCents: number | null; effectiveAt: string; charge: { outcome: string; reason: string | null } | null }>(`${base}/subscription/plan`, { plan, ...reason });
    if (r.effect === 'kept') return `A conta continua no plano ${label(plan)}`;
    if (r.effect === 'next_cycle') return `Plano ${label(plan)} a partir de ${formatDate(r.effectiveAt)}`;
    if (!r.amountCents) return `Plano ${label(plan)} ativo`;
    const charged = r.charge?.outcome === 'paid' ? ', cobrado no cartão'
      : r.charge && r.charge.outcome !== 'pending' ? '. O cartão recusou: nova tentativa automática' : '';
    return `Plano ${label(plan)} ativo. Proporcional deste ciclo: ${formatPrice(r.amountCents)}${charged}`;
  }).then(() => setChanging(null));

  const resume = () => run('resume', async () => {
    await post(`${base}/subscription/resume`);
    return 'Cancelamento desfeito: a assinatura continua';
  });

  /** O que o cartão de cada plano oferece, conforme a situação da conta. */
  function actions(key: PlanKey): ReactNode {
    if (!sub!.responsible || blocked || nonpayment) return null;
    const current = sub!.plan === key;
    const subscribeButton = (primary: boolean) => (
      <Button variant={primary ? 'primary' : 'default'} disabled={busy !== null} onClick={() => checkout(key)}>Assinar agora</Button>
    );
    if (pending) {
      // Conta nova (sem unidade): os dois caminhos passam pelo cadastro da clínica.
      const register = (mode: 'teste' | 'assinar') => () => navigate(`/workspace/clinica/cadastro?plano=${key}&modo=${mode}`);
      return (
        <>
          <Button variant={suggested === key || (!suggested && key === 'max') ? 'primary' : 'default'} disabled={busy !== null}
            onClick={() => (noUnit ? register('assinar')() : checkout(key))}>
            Assinar
          </Button>
          <Button variant="ghost" className="plan-trial" busy={busy === `trial:${key}`} busyLabel="Iniciando o teste…" disabled={busy !== null}
            onClick={noUnit ? register('teste') : () => startTrial(key)}>
            Você pode testar por {catalog!.trialDays} dias grátis, sem custo adicional
          </Button>
        </>
      );
    }
    if (ended) return subscribeButton(current || sub!.plan === null);
    if (inTrial) {
      return current ? subscribeButton(true)
        : <Button disabled={busy !== null} onClick={() => askChange(key)}>Migrar para este plano</Button>;
    }
    if (active) {
      if (sub!.cancelAtPeriodEnd) return null;
      if (current) {
        return sub!.pendingPlan
          ? <Button busy={busy === `plan:${key}`} disabled={busy !== null} onClick={() => changePlan(key)}>Manter o {label(key)}</Button>
          : null;
      }
      if (sub!.pendingPlan === key) return null;
      return <Button variant={price(key) > price(sub!.plan) ? 'primary' : 'default'} disabled={busy !== null} onClick={() => askChange(key)}>Migrar para este plano</Button>;
    }
    return null;
  }

  return (
    <>
      <PageHead title={pending ? 'Escolha o seu plano' : 'Plano e assinatura'}
        subtitle={pending
          ? noUnit
            ? `Assine no cartão ou teste ${catalog.trialDays} dias grátis, sem cartão. Em seguida, você cadastra a clínica. O plano vale para todas as unidades.`
            : `Comece com ${catalog.trialDays} dias grátis, sem cartão. O plano vale para todas as unidades da clínica.`
          : 'O plano e a assinatura são da conta e valem para todas as unidades.'} />
      <div className="stack" style={{ gap: 20 }}>
        {!sub.responsible && (
          <div className="alert info" role="note">
            <Icon name="info" size={16} />
            <span>
              {pending ? 'Quem escolhe o plano' : 'Quem muda o plano e a assinatura'} é quem responde pela assinatura{responsibleName ? ` (${responsibleName})` : ''}.
              {pending && ' Até lá, nada é gravado nas unidades.'}
            </span>
          </div>
        )}
        {nonpayment && (
          <div className="alert danger" role="alert">
            <Icon name="lock" size={16} />
            <span>
              <strong>Conta suspensa por falta de pagamento</strong> e em somente leitura. Nenhum dado foi apagado.{' '}
              {sub.responsible
                ? <>Troque o cartão: a fatura em aberto é cobrada na hora e a conta volta a gravar. <button type="button" className="btn-link" onClick={() => setCardOpen(true)}>Trocar o cartão</button></>
                : <>Quem regulariza é quem responde pela assinatura{responsibleName ? ` (${responsibleName})` : ''}.</>}
            </span>
          </div>
        )}
        {!nonpayment && failedInvoice && (
          <div className="alert warning" role="alert">
            <Icon name="alert" size={16} />
            <span>
              <strong>Pagamento recusado</strong> ({failedInvoice.description}, {formatPrice(failedInvoice.amountCents)}).
              {failedInvoice.nextAttemptAt && ` Nova tentativa automática em ${formatDate(failedInvoice.nextAttemptAt)}.`}
              {sub.responsible
                ? <> Para pagar agora, <button type="button" className="btn-link" onClick={() => setCardOpen(true)}>troque o cartão</button>.</>
                : ' Avise quem responde pela assinatura.'}
            </span>
          </div>
        )}
        {inTrial && sub.trialEndsAt && (
          <div className="alert info" role="note">
            <Icon name="clock" size={16} />
            <span>
              Teste grátis do plano {label(sub.plan)}: {trialText}, até {formatDateTime(sub.trialEndsAt)}.
              {sub.responsible && ' Assine quando quiser: os dias de teste que faltarem são mantidos e a primeira cobrança é no fim do teste.'}
            </span>
          </div>
        )}
        {active && sub.cancelAtPeriodEnd && sub.period && (
          <div className="alert warning" role="status">
            <Icon name="alert" size={16} />
            <span>
              <strong>Cancelamento pedido.</strong> A assinatura continua até {formatDate(sub.period.end)}; depois disso a conta fica somente leitura.
              Nenhum dado é apagado.
            </span>
          </div>
        )}
        {active && sub.pendingPlan && sub.period && (
          <div className="alert info" role="status">
            <Icon name="swap" size={16} />
            <span>Troca agendada: a conta passa para o plano {label(sub.pendingPlan)} em {formatDate(sub.period.end)}. Até lá, continua no {label(sub.plan)}.</span>
          </div>
        )}
        {ended && (
          <div className="alert warning" role="note">
            <Icon name="lock" size={16} />
            <span>
              {sub.suspensionReason === 'canceled' ? 'A assinatura foi cancelada' : 'O teste grátis terminou'} e a conta está em somente leitura.
              Nenhum dado foi apagado: a consulta e a exportação continuam disponíveis.
              {sub.responsible && ' Para voltar a usar, assine um dos planos abaixo.'}
            </span>
          </div>
        )}
        {blocked && (
          <div className="alert danger" role="alert">
            <Icon name="lock" size={16} />
            <span>A conta está suspensa e em somente leitura.{support && <> Para regularizar, <Link to={support}>fale com o suporte</Link>.</>}</span>
          </div>
        )}
        <ErrorAlert error={error} />

        <div className="plan-grid">
          {catalog.plans.map((p) => {
            const current = !pending && sub.plan === p.key;
            const picked = suggested === p.key;
            const isOpen = Boolean(open[p.key]);
            const toggle = () => setOpen((o) => ({ ...o, [p.key]: !o[p.key] }));
            const details = (items: string[]) => isOpen && items.length > 0 && (
              <ul className="plan-detail">{items.map((d) => <li key={d}>{d}</li>)}</ul>
            );
            return (
              // O cartão inteiro abre e fecha o detalhe; para o teclado e o leitor de tela, o botão "Ver…" faz o mesmo.
              <section key={p.key} className={`plan-card${current || picked ? ' featured' : ''}${isOpen ? ' open' : ''}`} aria-label={`Plano ${p.label}`}
                onClick={(e) => { if (!(e.target as Element).closest('button, a')) toggle(); }}>
                <header>
                  <h2>{p.label}</h2>
                  {current && <span className="tag brand">Plano atual</span>}
                  {picked && <span className="tag brand">Sua escolha</span>}
                  {active && sub.pendingPlan === p.key && sub.period && <span className="tag info">A partir de {formatDate(sub.period.end)}</span>}
                </header>
                <p className="plan-price"><strong>{formatPrice(p.monthlyPriceCents)}</strong> <span>por mês</span></p>
                <ul className="plan-list">
                  {catalog.essentials.map((e) => (
                    <li key={e.label}><Icon name="check" size={16} /><span>{e.label}{details(e.details)}</span></li>
                  ))}
                  {extras.map((f) => {
                    const has = p.features.some((x) => x.key === f.key);
                    return (
                      <li key={f.key} className={has ? undefined : 'off'}>
                        <Icon name={has ? 'check' : 'x'} size={16} />
                        <span>
                          {f.label}
                          {has && f.comingSoon && <> <span className="tag warning">em breve</span></>}
                          {!has && <span className="sr-only"> (não incluído)</span>}
                          {has && details(f.details)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <button type="button" className="plan-more" aria-expanded={isOpen} onClick={toggle}>
                  {isOpen ? 'Ver menos' : 'Ver tudo o que o plano inclui'} <Icon name="chevronDown" size={16} />
                </button>
                <div className="plan-actions">{actions(p.key)}</div>
              </section>
            );
          })}
        </div>

        {!pending && sub.monthly && (
          <div className="stack" style={{ gap: 20, maxWidth: 880 }}>
            <Card title="Sua assinatura">
              <dl className="kv">
                <dt>Situação</dt>
                <dd>{active ? (sub.cancelAtPeriodEnd ? 'Ativa, com cancelamento pedido' : 'Ativa')
                  : inTrial ? 'Teste grátis' : sub.suspensionReason === 'canceled' ? 'Cancelada (somente leitura)'
                  : sub.suspensionReason === 'trial_expired' ? 'Teste encerrado (somente leitura)'
                  : nonpayment ? 'Suspensa por falta de pagamento (somente leitura)' : 'Suspensa (somente leitura)'}</dd>
                <dt>Valor mensal</dt>
                <dd>
                  {formatPrice(sub.monthly.totalCents)}
                  {sub.monthly.extraClinics > 0 && (sub.monthly.complete
                    ? ` (plano ${formatPrice(sub.monthly.planCents)} + ${clinicsText(sub.monthly.extraClinics)})`
                    : ` + ${clinicsText(sub.monthly.extraClinics)}, com valor a combinar`)}
                </dd>
                <dt>Unidades</dt>
                <dd>{sub.clinics} ({sub.includedClinics === 1 ? '1 incluída' : `${sub.includedClinics} incluídas`} no plano)</dd>
                {active && sub.period && new Date(sub.period.start).getTime() > Date.now() && (
                  // Assinou durante o teste: o teste segue até o início do primeiro período pago.
                  <>
                    <dt>Teste grátis até</dt><dd>{formatDateTime(sub.period.start)}</dd>
                    <dt>{sub.cancelAtPeriodEnd ? 'Termina em' : 'Primeira cobrança'}</dt>
                    <dd>{sub.cancelAtPeriodEnd ? formatDate(sub.period.end)
                      : `${formatDate(sub.period.start)}${billing.card ? `, no cartão final ${billing.card.last4}` : ''}`}</dd>
                  </>
                )}
                {active && sub.period && new Date(sub.period.start).getTime() <= Date.now() && (
                  <>
                    <dt>Período atual</dt><dd>{formatDate(sub.period.start)} a {formatDate(sub.period.end)}</dd>
                    <dt>{sub.cancelAtPeriodEnd ? 'Termina em' : 'Próxima renovação'}</dt>
                    <dd>{formatDate(sub.period.end)}{!sub.cancelAtPeriodEnd && billing.collection === 'card' && billing.card ? `, cobrada no cartão final ${billing.card.last4}` : ''}</dd>
                  </>
                )}
                {inTrial && sub.trialEndsAt && (<><dt>Teste grátis até</dt><dd>{formatDateTime(sub.trialEndsAt)}</dd></>)}
                <dt>Responsável</dt><dd>{responsibleName ?? '—'}{sub.responsible ? ' (você)' : ''}</dd>
              </dl>
              {active && sub.responsible && (
                <div className="row wrap" style={{ marginTop: 14 }}>
                  {sub.cancelAtPeriodEnd
                    ? <Button variant="primary" size="sm" busy={busy === 'resume'} disabled={busy !== null} onClick={resume}>Manter a assinatura</Button>
                    : <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setCanceling(true)}>Cancelar a assinatura</Button>}
                </div>
              )}
            </Card>
            {(billing.collection === 'card' || billing.card || billing.profile) && (
              <>
                <Card title="Forma de pagamento"
                  actions={canChangeCard && <Button size="sm" icon="card" onClick={() => setCardOpen(true)}>Trocar o cartão</Button>}>
                  {billing.card ? (
                    <dl className="kv">
                      <dt>Cartão</dt><dd>{BRAND_LABEL[billing.card.brand] ?? billing.card.brand} final {billing.card.last4}</dd>
                      <dt>Validade</dt><dd>{String(billing.card.expMonth).padStart(2, '0')}/{billing.card.expYear}</dd>
                      <dt>Titular</dt><dd>{billing.card.holderName}</dd>
                      <dt>Cobrança</dt><dd>Automática, todo mês. Se o cartão recusar, novas tentativas em {billing.retryDays.join(', ')} dias.</dd>
                    </dl>
                  ) : <p className="subtle">Nenhum cartão cadastrado.</p>}
                </Card>
                <Card title="Dados de cobrança"
                  actions={sub.responsible && <Button size="sm" icon="edit" onClick={() => setProfileOpen(true)}>Editar</Button>}>
                  {billing.profile ? (
                    <dl className="kv">
                      <dt>Titular</dt><dd>{billing.profile.name}</dd>
                      <dt>{billing.profile.document.length === 14 ? 'CNPJ' : 'CPF'}</dt><dd>{formatDocument(billing.profile.document)}</dd>
                      <dt>E-mail</dt><dd>{billing.profile.email}</dd>
                      <dt>Telefone</dt><dd>{billing.profile.phone}</dd>
                      <dt>Endereço</dt><dd>{addressLine(billing.profile.address) || '—'}</dd>
                    </dl>
                  ) : <p className="subtle">Ainda não preenchidos.</p>}
                </Card>
                <Card title="Faturas" bodyClass="">
                  {billing.invoices.length === 0 ? <p className="subtle panel-pad">Nenhuma fatura ainda.</p> : (
                    <div className="table-wrap">
                      <table className="table" aria-label="Faturas">
                        <thead><tr><th>Nº</th><th>Descrição</th><th>Vencimento</th><th className="num">Valor</th><th>Situação</th></tr></thead>
                        <tbody>
                          {billing.invoices.map((i) => (
                            <tr key={i.id}>
                              <td>{i.number}</td>
                              <td>{i.description}{i.periodStart && i.periodEnd && <div className="subtle">{formatDate(i.periodStart)} a {formatDate(i.periodEnd)}</div>}</td>
                              <td style={{ whiteSpace: 'nowrap' }}>{formatDate(i.dueAt)}</td>
                              <td className="num" style={{ whiteSpace: 'nowrap' }}>{formatPrice(i.amountCents)}</td>
                              <td><InvoiceStatus i={i} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>
              </>
            )}
            <Card title="Histórico" bodyClass="">
              {sub.events.length === 0 ? <p className="subtle panel-pad">Nada registrado ainda.</p> : (
                <div className="table-wrap">
                  <table className="table" aria-label="Histórico da assinatura">
                    <thead><tr><th>Data</th><th>O que aconteceu</th><th className="num">Valor</th></tr></thead>
                    <tbody>
                      {sub.events.map((e) => {
                        const d = describeEvent(e);
                        return (
                          <tr key={e.id}>
                            <td style={{ whiteSpace: 'nowrap' }}>{formatDate(e.createdAt)}</td>
                            <td>{d.text}{d.note && <div className="subtle">{d.note}</div>}</td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>{d.value}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>
        )}

        <div className="plan-notes">
          <Card title="Como funciona">
            <dl className="kv">
              <dt>Teste grátis</dt>
              <dd>{catalog.trialDays} dias, sem cartão, uma vez por conta. Se terminar sem assinatura, a conta fica somente leitura: nada é apagado e a exportação continua disponível.</dd>
              <dt>Assinatura</dt>
              <dd>Mensal, no cartão de crédito, com cobrança automática. Quem assina durante o teste não perde os dias que faltam: o cartão é verificado na hora e a primeira cobrança é no fim do teste.</dd>
              <dt>Pagamento recusado</dt>
              <dd>Novas tentativas automáticas 1, 3 e 7 dias depois. Sem pagamento, a conta fica somente leitura até a troca do cartão; nada é apagado.</dd>
              <dt>Troca de plano</dt>
              <dd>Para o plano maior vale na hora, com a diferença proporcional aos dias que faltam no ciclo, cobrada no cartão. Para o menor, vale no ciclo seguinte.</dd>
              <dt>Unidades</dt>
              <dd>
                {catalog.includedClinics === 1 ? '1 unidade incluída' : `${catalog.includedClinics} unidades incluídas`}. Unidade adicional:{' '}
                {catalog.additionalClinicPriceCents === null ? 'consulte' : `${formatPrice(catalog.additionalClinicPriceCents)} por mês`}.
              </dd>
              <dt>Cancelamento</dt>
              <dd>Quando quiser. A assinatura vale até o fim do período pago e depois a conta fica somente leitura.</dd>
            </dl>
          </Card>
        </div>
      </div>

      {cardOpen && (
        <CardModal base={base} onClose={() => setCardOpen(false)}
          onDone={async (r) => {
            setCardOpen(false);
            await Promise.all([load(), reload(), refresh()]);
            toast.show(r.retried === 0 ? 'Cartão trocado' : r.paid === r.retried ? 'Cartão trocado e pagamento aprovado' : 'Cartão trocado, mas o pagamento em aberto foi recusado');
          }} />
      )}
      {profileOpen && (
        <ProfileModal base={base} initial={billing.profile ?? billing.suggestion} onClose={() => setProfileOpen(false)}
          onDone={async () => {
            setProfileOpen(false);
            await load();
            toast.show('Dados de cobrança salvos');
          }} />
      )}
      {changing && (
        <ConfirmDialog title={`Deseja migrar para o plano ${label(changing)}?`} confirmLabel="Sim, migrar" busy={busy === `plan:${changing}`}
          onCancel={() => setChanging(null)} onConfirm={() => changePlan(changing)}
          message={<div className="stack" style={{ gap: 16 }}>
            <ChangePlanMessage sub={sub} catalog={catalog} to={changing} />
            {price(changing) < price(sub.plan) && (
              <fieldset className="plan-why">
                <legend>O que te fez mudar de ideia? <span className="subtle">(opcional)</span></legend>
                {catalog.changeReasons.map((r) => (
                  <label key={r.key}>
                    <input type="radio" name="motivo" checked={why.reason === r.key} onChange={() => setWhy((w) => ({ ...w, reason: r.key }))} />
                    {r.label}
                  </label>
                ))}
                <Field label="Quer contar mais?" hint="Ajuda a equipe do Fichaclin a melhorar o plano.">
                  <Textarea rows={3} maxLength={500} value={why.note} onChange={(e) => setWhy((w) => ({ ...w, note: e.target.value }))} />
                </Field>
              </fieldset>
            )}
          </div>} />
      )}
      {canceling && sub.period && (
        <CancelModal base={base} endsAt={sub.period.end} onClose={() => setCanceling(false)}
          onDone={async () => {
            setCanceling(false);
            await Promise.all([load(), reload(), refresh()]);
            toast.show('Cancelamento pedido');
          }} />
      )}
    </>
  );
}

/** Explica, antes de confirmar, quando a troca de plano vale e o que muda no valor. */
function ChangePlanMessage({ sub, catalog, to }: { sub: Subscription; catalog: PlanCatalog; to: PlanKey }) {
  const price = (key: string | null) => catalog.plans.find((p) => p.key === key)?.monthlyPriceCents ?? 0;
  const diff = price(to) - price(sub.plan);
  if (sub.billingStatus === 'trial') {
    return <p>A migração vale agora e o teste grátis continua até {formatDateTime(sub.trialEndsAt)}. Nada é cobrado.</p>;
  }
  if (diff > 0 && sub.period) {
    const start = new Date(sub.period.start).getTime();
    const end = new Date(sub.period.end).getTime();
    const left = Math.min(1, Math.max(0, (end - Date.now()) / (end - start)));
    return (
      <div className="stack" style={{ gap: 10 }}>
        <p>A migração vale agora.</p>
        <p>Neste ciclo entra só a diferença proporcional aos dias que faltam: cerca de <strong>{formatPrice(Math.round(diff * left))}</strong>.
          A partir de {formatDate(sub.period.end)}, a mensalidade do plano passa a ser {formatPrice(price(to))}.</p>
      </div>
    );
  }
  const lost = catalog.plans.find((p) => p.key === sub.plan)?.features.filter((f) => !catalog.plans.find((p) => p.key === to)?.features.some((x) => x.key === f.key)) ?? [];
  return (
    <div className="stack" style={{ gap: 10 }}>
      <p>O plano {label(sub.plan)} continua até {formatDate(sub.period?.end)}, fim do período atual. A partir daí a conta passa para o {label(to)}, por {formatPrice(price(to))} por mês.</p>
      {lost.length > 0 && <p>Deixam de estar disponíveis: {lost.map((f) => (f.comingSoon ? `${f.label} (em breve)` : f.label)).join('; ')}.</p>}
      <p>Você pode desistir da migração até essa data.</p>
    </div>
  );
}

/** Cancelamento da assinatura: só o responsável, confirmando com a própria senha. */
function CancelModal({ base, endsAt, onClose, onDone }: { base: string; endsAt: string; onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await post(`${base}/subscription/cancel`, { password });
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal title="Cancelar a assinatura" onClose={onClose} closeOnBackdrop={false}>
      <form className="stack" onSubmit={submit}>
        <p className="muted">
          A assinatura continua ativa até <strong>{formatDate(endsAt)}</strong>, fim do período atual. Depois disso a conta fica somente leitura:
          nenhum dado é apagado, e a consulta e a exportação de todos os prontuários continuam disponíveis.
        </p>
        <p className="muted">Você pode desistir do cancelamento até essa data.</p>
        <Field label="Sua senha" hint="Para confirmar que é você.">
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Field>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Voltar</button>
          <Button type="submit" variant="danger" busy={busy} busyLabel="Cancelando…">Cancelar a assinatura</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Situação de uma fatura, em palavras. */
function InvoiceStatus({ i }: { i: Invoice }) {
  switch (i.status) {
    case 'paid': return <span className="tag success">Paga{i.paidAt ? ` em ${formatDate(i.paidAt)}` : ''}</span>;
    case 'open': return <span className="tag info">{new Date(i.dueAt).getTime() > Date.now() ? 'A vencer' : 'Em processamento'}</span>;
    case 'failed': return (
      <>
        <span className="tag warning">Recusada</span>
        {i.nextAttemptAt && <div className="subtle">Nova tentativa em {formatDate(i.nextAttemptAt)}</div>}
      </>
    );
    case 'uncollectible': return <span className="tag danger">Não paga</span>;
    default: return <span className="tag">Cancelada</span>;
  }
}

/** Trocar o cartão: verificação do cartão novo (com a autenticação do banco, se vier) e nova cobrança do que está em aberto. */
function CardModal({ base, onClose, onDone }: { base: string; onClose: () => void; onDone: (r: { retried: number; paid: number }) => void }) {
  const { config, error: configError } = usePaymentsConfig();
  const { send, dialog } = useBankChallenge(base);
  const [card, setCard] = useState<CardForm>(emptyCard);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!config) return;
    setError(null);
    setBusy(true);
    try {
      const t = await tokenizeCard(config, card);
      onDone(await send<{ retried: number; paid: number }>(`${base}/payment-method`, { card: { token: t.token, holderName: t.holderName } }));
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <>
      <Modal title="Trocar o cartão" onClose={onClose} closeOnBackdrop={false} wide>
        <form className="stack" onSubmit={submit}>
          <p className="muted">O cartão novo é verificado sem cobrança e passa a ser usado nas próximas mensalidades. Se houver pagamento em aberto, ele é cobrado na hora.</p>
          {configError ? <ErrorAlert error={configError} /> : !config ? <Skeleton lines={4} /> : <CardFields value={card} onChange={setCard} config={config} />}
          <ErrorAlert error={error} />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose}>Voltar</button>
            <Button type="submit" variant="primary" icon="lock" busy={busy} busyLabel="Verificando…" disabled={!config}>Salvar o cartão</Button>
          </div>
        </form>
      </Modal>
      {dialog}
    </>
  );
}

/** Editar os dados de cobrança (titular). */
function ProfileModal({ base, initial, onClose, onDone }: { base: string; initial: BillingProfile | null; onClose: () => void; onDone: () => void }) {
  const [p, setP] = useState<BillingProfile>(() => ({ name: '', document: '', email: '', phone: '', ...(initial ?? {}), address: { ...(initial?.address ?? {}) } }));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isValidDocument(p.document)) return setError(new Error('CPF ou CNPJ inválido. Confira os números.'));
    setBusy(true);
    try {
      await put(`${base}/billing/profile`, p);
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal title="Dados de cobrança" onClose={onClose} closeOnBackdrop={false} wide>
      <form className="stack" onSubmit={submit}>
        <BillingProfileFields p={p} onChange={setP} />
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Voltar</button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Salvando…">Salvar</Button>
        </div>
      </form>
    </Modal>
  );
}
