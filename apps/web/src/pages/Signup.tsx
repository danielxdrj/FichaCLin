import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, post } from '../lib/api';
import { PLAN_LABEL } from '../lib/format';
import { formatPrice, planFromSearch, usePlanCatalog, type PlanKey } from '../lib/plans';
import { useSession } from '../lib/session';
import { rememberArea } from '../lib/area';
import { Button, ErrorAlert, Field, Input, Modal, PasswordInput, usePageTitle } from '../components/ui';
import { AuthFrame } from './Login';

interface LegalDoc { title: string; body: string; version: number }

/** Aceite de Termos e Política com leitura dos textos vigentes num diálogo. Reaproveitado no convite. */
export function TermsCheck({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const [docs, setDocs] = useState<Record<string, LegalDoc>>({});
  const [open, setOpen] = useState<LegalDoc | null>(null);
  useEffect(() => {
    Promise.all([api<LegalDoc>('/legal/terms'), api<LegalDoc>('/legal/privacy')])
      .then(([terms, privacy]) => setDocs({ terms, privacy }))
      .catch(() => setDocs({}));
  }, []);
  const show = (k: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    if (docs[k]) setOpen(docs[k]);
  };
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span>
          Tenho 18 anos ou mais e aceito os <a href="/termos" onClick={show('terms')}>Termos de Uso</a> e a{' '}
          <a href="/privacidade" onClick={show('privacy')}>Política de Privacidade</a>.
        </span>
      </label>
      {open && (
        <Modal title={`${open.title} (versão ${open.version})`} onClose={() => setOpen(null)} wide
          footer={<button type="button" className="btn" data-close onClick={() => setOpen(null)}>Fechar</button>}>
          <div className="legal-doc" style={{ maxHeight: '60vh' }}>{open.body.replace(/\*\*/g, '')}</div>
        </Modal>
      )}
    </>
  );
}

const PLAN_KEYS: PlanKey[] = ['simples', 'max'];
const PLAN_PITCH: Record<PlanKey, string> = {
  simples: 'Tudo o que é essencial para o atendimento.',
  max: 'O essencial, mais Modelo 3D. Em breve: automações e leitura de radiografia por IA.',
};

/**
 * Cadastro de quem contrata: só os dados da PESSOA. Ela vira Master (responsável pela assinatura) de uma conta
 * ainda sem plano e sem clínica cadastrada, e entra no Sistema em modo visualização (exemplos).
 * - O plano pode vir escolhido no link do site (`?plano=`, `&assinar=1`): depois do cadastro, a pessoa vai direto
 *   aos planos, com ele marcado. O teste grátis e a assinatura começam no cadastro da clínica.
 * - "Você também atende pacientes?": quem atende informa o CRO e, ao cadastrar a clínica, pode entrar como
 *   dentista; quem só administra fica Master, sem acesso aos prontuários.
 */
export function SignupPage() {
  usePageTitle('Criar conta');
  const { refresh } = useSession();
  const navigate = useNavigate();
  const { search } = useLocation();
  const { catalog } = usePlanCatalog();
  const [plan, setPlan] = useState<PlanKey | null>(() => planFromSearch(search));
  // Botão "Assinar agora" do site: depois do cadastro, a tela do plano abre a confirmação do pedido de assinatura.
  const subscribe = plan !== null && new URLSearchParams(search).get('assinar') === '1';
  const [attends, setAttends] = useState<boolean | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '', cro: '' });
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form, v: string) => setForm({ ...form, [k]: v });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (attends === null) return setError(new Error('Diga se você também atende pacientes.'));
    if (form.password !== form.confirm) return setError(new Error('As senhas digitadas não são iguais.'));
    if (!accept) return setError(new Error('Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.'));
    setBusy(true);
    try {
      await post('/auth/signup', {
        name: form.name, email: form.email, password: form.password,
        attends, cro: attends ? form.cro : null, acceptTerms: accept,
      });
      // Com o plano escolhido no site, a entrada leva aos planos (com ele marcado); sem, ao modo visualização
      // (o navegador pode lembrar o Workspace de outra pessoa que entrou antes nele).
      rememberArea(plan ? 'workspace' : 'sistema');
      navigate(plan ? `/cadastro?plano=${plan}${subscribe ? '&assinar=1' : ''}` : '/', { replace: true });
      await refresh();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <div className="intro">
        <h1>{subscribe ? 'Assine o Fichaclin' : plan ? 'Comece o teste grátis' : 'Crie a sua conta'}</h1>
        <p>
          {subscribe ? `Crie a sua conta. Em seguida, você cadastra a clínica e assina o plano ${PLAN_LABEL[plan]}.`
            : plan ? `Crie a sua conta. Em seguida, você cadastra a clínica e começa ${catalog?.trialDays ?? 7} dias grátis no plano ${PLAN_LABEL[plan]}, sem cartão.`
            : 'Ao entrar, você conhece o sistema com exemplos. Quando quiser começar, escolhe o plano e cadastra a clínica.'}{' '}
          Você será o Master da conta: quem administra a clínica e as unidades e responde pela assinatura.
        </p>
      </div>
      <form className="stack" onSubmit={submit}>
        <Field label="Seu nome completo"><Input value={form.name} onChange={(e) => set('name', e.target.value)} autoComplete="name" required autoFocus /></Field>
        <Field label="E-mail profissional"><Input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} autoComplete="username" required /></Field>
        {plan && (
          <fieldset className="choice-group">
            <legend>Plano</legend>
            <div className="choice-row">
              {PLAN_KEYS.map((k) => {
                const info = catalog?.plans.find((x) => x.key === k);
                return (
                  <label key={k} className={`choice${plan === k ? ' checked' : ''}`}>
                    <input type="radio" className="sr-only" name="plano" checked={plan === k} onChange={() => setPlan(k)} />
                    <span className="choice-text">
                      <strong>{PLAN_LABEL[k]}</strong>
                      <small>{info ? `${formatPrice(info.monthlyPriceCents)} por mês` : 'Carregando o valor…'}</small>
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="hint">{PLAN_PITCH[plan]}</p>
          </fieldset>
        )}
        <fieldset className="choice-group">
          <legend>Você também atende pacientes?</legend>
          <div className="choice-row">
            <label className={`choice${attends === true ? ' checked' : ''}`}>
              <input type="radio" className="sr-only" name="atende" checked={attends === true} onChange={() => setAttends(true)} />
              <span className="choice-text"><strong>Sim, sou dentista</strong><small>Também atendo nas unidades da clínica.</small></span>
            </label>
            <label className={`choice${attends === false ? ' checked' : ''}`}>
              <input type="radio" className="sr-only" name="atende" checked={attends === false} onChange={() => setAttends(false)} />
              <span className="choice-text"><strong>Não, só administro</strong><small>Cuido da conta, sem acesso aos prontuários.</small></span>
            </label>
          </div>
        </fieldset>
        {attends && (
          <Field label="CRO">
            <Input value={form.cro} onChange={(e) => set('cro', e.target.value)} placeholder="CRO-SP 12345" required maxLength={30} />
          </Field>
        )}
        <Field label="Senha" hint="Pelo menos 10 caracteres, com letras e números.">
          <PasswordInput value={form.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" required minLength={10} />
        </Field>
        <Field label="Repita a senha">
          <PasswordInput value={form.confirm} onChange={(e) => set('confirm', e.target.value)} autoComplete="new-password" required />
        </Field>
        <TermsCheck checked={accept} onChange={setAccept} />
        <ErrorAlert error={error} />
        <Button type="submit" variant="primary" size="lg" block busy={busy} busyLabel="Criando a conta…">{plan ? 'Criar conta e continuar' : 'Criar conta'}</Button>
      </form>
      <p className="auth-switch">Já usa o Fichaclin? <Link to="/">Entrar</Link></p>
    </AuthFrame>
  );
}
