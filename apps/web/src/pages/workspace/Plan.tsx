import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { post } from '../../lib/api';
import { formatDateTime, PLAN_LABEL } from '../../lib/format';
import { formatPrice, planFromSearch, usePlanCatalog, type PlanKey } from '../../lib/plans';
import { useSession } from '../../lib/session';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { Icon } from '../../components/Icon';
import { Button, Card, ErrorAlert, PageHead, Skeleton, useToast } from '../../components/ui';

/**
 * Workspace · Plano. Enquanto a conta não tem plano, é a tela "Escolha o seu plano": quem responde pela assinatura
 * escolhe e o teste grátis começa na hora (uma vez por conta, sem cartão). Depois, mostra o plano da conta e o
 * que cada um inclui. O plano escolhido no site chega pelo endereço (`?plano=`) e vem destacado.
 */
export function WorkspacePlanPage() {
  const { accountId, overview, reload } = useWorkspace();
  const { refresh } = useSession();
  const { catalog, error: loadError } = usePlanCatalog();
  const { search } = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState<PlanKey | null>(null);
  const [error, setError] = useState<unknown>(null);
  const { account, masters, clinics } = overview;
  const pending = account.suspensionReason === 'plan_required';
  const suggested = pending ? planFromSearch(search) : null;
  const responsible = masters.find((m) => m.responsible);
  const support = clinics[0] ? `/workspace/clinicas/${clinics[0].id}/suporte?novo=contratar` : null;

  async function choose(plan: PlanKey) {
    setError(null);
    setBusy(plan);
    try {
      await post(`/workspace/accounts/${accountId}/plan`, { plan });
      await Promise.all([reload(), refresh()]);
      toast.show(`Teste grátis do plano ${PLAN_LABEL[plan]} iniciado`);
      navigate('/workspace');
    } catch (err) {
      setError(err);
      setBusy(null);
    }
  }

  if (!catalog) return loadError ? <ErrorAlert error={loadError} /> : <Skeleton lines={8} />;
  // Recursos que diferenciam os planos: a lista é a do plano mais completo.
  const extras = catalog.plans.reduce((all, p) => (p.features.length > all.length ? p.features : all), catalog.plans[0]?.features ?? []);
  const days = account.trialDaysLeft;

  return (
    <>
      <PageHead title={pending ? 'Escolha o seu plano' : 'Plano'}
        subtitle={pending
          ? `Comece com ${catalog.trialDays} dias grátis, sem cartão. O plano vale para todas as clínicas da conta.`
          : 'O plano é da conta e vale para todas as clínicas dela.'} />
      <div className="stack" style={{ gap: 20 }}>
        {pending && !account.responsible && (
          <div className="alert info" role="note">
            <Icon name="info" size={16} />
            <span>Quem escolhe o plano é quem responde pela assinatura{responsible ? ` (${responsible.name})` : ''}. Até lá, nada é gravado nas clínicas.</span>
          </div>
        )}
        {!pending && account.billingStatus === 'trial' && account.trialEndsAt && (
          <div className="alert info" role="note">
            <Icon name="clock" size={16} />
            <span>
              Teste grátis{account.plan ? ` do plano ${PLAN_LABEL[account.plan] ?? account.plan}` : ''}:{' '}
              {days === 0 ? 'termina hoje' : `faltam ${days} ${days === 1 ? 'dia' : 'dias'}`}, até {formatDateTime(account.trialEndsAt)}.
              {support && <> Para assinar, <Link to={support}>fale com o suporte</Link>.</>}
            </span>
          </div>
        )}
        {account.suspensionReason === 'trial_expired' && (
          <div className="alert warning" role="note">
            <Icon name="lock" size={16} />
            <span>O teste grátis terminou e a conta está em somente leitura. Nenhum dado foi apagado.
              {support && <> Para continuar, <Link to={support}>assine pelo suporte</Link>.</>}</span>
          </div>
        )}
        <ErrorAlert error={error} />
        <div className="plan-grid">
          {catalog.plans.map((p) => {
            const current = !pending && account.plan === p.key;
            const picked = suggested === p.key;
            return (
              <section key={p.key} className={`plan-card${current || picked ? ' featured' : ''}`} aria-label={`Plano ${p.label}`}>
                <header>
                  <h2>{p.label}</h2>
                  {current && <span className="tag brand">Plano atual</span>}
                  {picked && <span className="tag brand">Sua escolha</span>}
                </header>
                <p className="plan-price"><strong>{formatPrice(p.monthlyPriceCents)}</strong> <span>por mês</span></p>
                <ul className="plan-list">
                  <li><Icon name="check" size={16} /> Tudo o que é essencial para o atendimento</li>
                  {extras.map((f) => {
                    const has = p.features.some((x) => x.key === f.key);
                    return (
                      <li key={f.key} className={has ? undefined : 'off'}>
                        <Icon name={has ? 'check' : 'x'} size={16} />
                        <span>{f.label}{!has && <span className="sr-only"> (não incluído)</span>}</span>
                      </li>
                    );
                  })}
                </ul>
                {pending && account.responsible && (
                  <Button variant={picked || (!suggested && p.key === 'max') ? 'primary' : 'default'} busy={busy === p.key} busyLabel="Iniciando o teste…"
                    disabled={busy !== null} onClick={() => choose(p.key)}>
                    Testar {catalog.trialDays} dias grátis
                  </Button>
                )}
              </section>
            );
          })}
        </div>
        <div className="plan-notes">
          <Card title="Todo plano inclui">
            <ul className="plan-list">
              {catalog.essentials.map((e) => <li key={e}><Icon name="check" size={16} /> {e}</li>)}
            </ul>
          </Card>
          <Card title="Como funciona">
            <dl className="kv">
              <dt>Teste grátis</dt>
              <dd>{catalog.trialDays} dias, sem cartão, uma vez por conta. Se terminar sem assinatura, a conta fica somente leitura: nada é apagado e a exportação continua disponível.</dd>
              <dt>Clínicas</dt>
              <dd>
                {catalog.includedClinics === 1 ? '1 clínica incluída' : `${catalog.includedClinics} clínicas incluídas`}. Clínica adicional:{' '}
                {catalog.additionalClinicPriceCents === null ? 'consulte' : `${formatPrice(catalog.additionalClinicPriceCents)} por mês`}.
              </dd>
              <dt>Cobrança</dt>
              <dd>Mensal.{!pending && support && <> Para assinar ou mudar de plano, <Link to={support}>fale com o suporte</Link>.</>}</dd>
            </dl>
          </Card>
        </div>
      </div>
    </>
  );
}
