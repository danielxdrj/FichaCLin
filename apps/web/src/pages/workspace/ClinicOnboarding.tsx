import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { post } from '../../lib/api';
import { PLAN_LABEL } from '../../lib/format';
import { formatPrice, planFromSearch, usePlanCatalog } from '../../lib/plans';
import { useSession } from '../../lib/session';
import { rememberArea } from '../../lib/area';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { Icon } from '../../components/Icon';
import { Button, Card, ErrorAlert, Field, Input, PageHead, Skeleton, useToast, usePageTitle } from '../../components/ui';
import { ClinicFields } from './ClinicData';

/** Dígitos do CNPJ com os dois verificadores (a API confere de novo). */
function validCnpj(value: string): boolean {
  const d = value.replace(/\D/g, '');
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const check = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const r = w.reduce((acc, x, i) => acc + Number(d[i]) * x, 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return check(12) === Number(d[12]) && check(13) === Number(d[13]);
}

/**
 * Workspace · Cadastro da clínica: o passo entre escolher o plano e usar o sistema, para a conta nova (sem
 * unidade). Pede os dados da clínica (nome, CNPJ, telefone, e-mail, endereço e o responsável técnico com CRO) e
 * cria a 1ª unidade com eles. Depois:
 * - `modo=teste`: o teste grátis começa na hora, sem cartão;
 * - `modo=assinar`: segue para a assinatura do plano.
 */
export function WorkspaceClinicOnboardingPage() {
  usePageTitle('Cadastrar a clínica');
  const { accountId, overview, reload } = useWorkspace();
  const { me, refresh } = useSession();
  const { catalog } = usePlanCatalog();
  const { search } = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const plan = planFromSearch(search);
  const trial = new URLSearchParams(search).get('modo') !== 'assinar';
  const canAttend = Boolean(me?.user.cro);
  const [c, setC] = useState<Record<string, any>>({ name: overview.account.name === 'Nova clínica' ? '' : overview.account.name, address: {} });
  const [unitName, setUnitName] = useState('');
  const [attends, setAttends] = useState(canAttend);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  // Já tem unidade (ou chegou sem escolher o plano): o lugar é a tela do plano.
  if (overview.clinics.length > 0 || !plan) return <Navigate to={`/workspace/plano${plan ? `?plano=${plan}` : ''}`} replace />;
  if (!overview.account.responsible) {
    return <Navigate to="/workspace/plano" replace />;
  }
  if (!catalog) return <Skeleton lines={8} />;
  const price = catalog.plans.find((p) => p.key === plan)?.monthlyPriceCents ?? 0;
  const set = (k: string, v: unknown) => setC({ ...c, [k]: v });
  const setAddr = (k: string, v: string) => setC({ ...c, address: { ...c.address, [k]: v } });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!validCnpj(c.cnpj ?? '')) return setError(new Error('CNPJ inválido. Confira os 14 números.'));
    setBusy(true);
    try {
      await post(`/workspace/accounts/${accountId}/onboarding`, {
        plan, mode: trial ? 'trial' : 'subscribe', attends: canAttend && attends, unitName: unitName.trim() || null, clinic: c,
      });
      await Promise.all([reload(), refresh()]);
      rememberArea('workspace');
      if (trial) {
        toast.show(`Clínica cadastrada. Teste grátis do plano ${PLAN_LABEL[plan!]} iniciado`);
        navigate('/workspace', { replace: true });
      } else {
        toast.show('Clínica cadastrada. Agora, a assinatura');
        navigate(`/workspace/plano?plano=${plan}&assinar=1`, { replace: true });
      }
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead crumb={<Link to="/workspace/plano">Planos</Link>} title="Cadastre a sua clínica"
        subtitle={trial
          ? `Último passo antes do teste grátis de ${catalog.trialDays} dias no plano ${PLAN_LABEL[plan]}, sem cartão.`
          : `Último passo antes de assinar o plano ${PLAN_LABEL[plan]}.`} />
      <form className="stack" style={{ gap: 20, maxWidth: 880 }} onSubmit={submit}>
        <div className="alert info" role="note">
          <Icon name="info" size={16} />
          <span>
            <strong>Plano {PLAN_LABEL[plan]}, {formatPrice(price)} por mês.</strong>{' '}
            {trial ? `Nada é cobrado nos ${catalog.trialDays} dias de teste. ` : ''}
            Os dados abaixo identificam a clínica (a empresa) e aparecem nos documentos exportados.{' '}
            <Link to={`/workspace/plano?plano=${plan}`}>Trocar o plano</Link>
          </span>
        </div>
        <Card title="Dados da clínica">
          <ClinicFields c={c} set={set} setAddr={setAddr} kind="clinica" required autoFocus />
        </Card>
        <Card title="Primeira unidade">
          <div className="form-grid">
            <Field className="col-6" label="Nome da unidade" hint="Opcional. Se a clínica tem mais de um endereço, por exemplo “Unidade Centro”. Sem nome, a unidade usa o nome da clínica.">
              <Input value={unitName} onChange={(e) => setUnitName(e.target.value)} maxLength={120} />
            </Field>
          </div>
          <p className="subtle" style={{ marginTop: 8 }}>A unidade nasce com os mesmos dados da clínica. Outras unidades você cadastra depois, em Unidades.</p>
          {canAttend && (
            <label className="check" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={attends} onChange={(e) => setAttends(e.target.checked)} />
              <span>Eu também atendo nesta unidade, como dentista ({me?.user.cro}).</span>
            </label>
          )}
        </Card>
        <ErrorAlert error={error} />
        <div className="row wrap" style={{ justifyContent: 'flex-end' }}>
          <Link className="btn" to="/workspace/plano">Voltar aos planos</Link>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Cadastrando…">
            {trial ? 'Cadastrar e começar o teste grátis' : 'Cadastrar e seguir para a assinatura'}
          </Button>
        </div>
      </form>
    </>
  );
}
