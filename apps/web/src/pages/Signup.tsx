import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, post } from '../lib/api';
import { useSession } from '../lib/session';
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

/** Cadastro de quem contrata: a pessoa vira Master (responsável pela assinatura) da conta, com a 1ª clínica e 7 dias grátis. */
export function SignupPage() {
  usePageTitle('Criar conta');
  const { refresh } = useSession();
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '', clinicName: '', cro: '' });
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form, v: string) => setForm({ ...form, [k]: v });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (form.password !== form.confirm) return setError(new Error('As senhas digitadas não são iguais.'));
    if (!accept) return setError(new Error('Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.'));
    setBusy(true);
    try {
      await post('/auth/signup', {
        name: form.name, email: form.email, password: form.password, clinicName: form.clinicName,
        cro: form.cro || null, acceptTerms: accept,
      });
      await refresh();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <div className="intro">
        <h1>Comece o teste grátis</h1>
        <p>7 dias com acesso completo, sem cartão. Você será o Master da conta: quem administra as clínicas e responde pela assinatura.</p>
      </div>
      <form className="stack" onSubmit={submit}>
        <Field label="Seu nome completo"><Input value={form.name} onChange={(e) => set('name', e.target.value)} autoComplete="name" required autoFocus /></Field>
        <Field label="E-mail profissional"><Input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} autoComplete="username" required /></Field>
        <Field label="Nome do consultório"><Input value={form.clinicName} onChange={(e) => set('clinicName', e.target.value)} autoComplete="organization" required /></Field>
        <Field label="CRO (se você atende)" hint="Com o CRO você já entra atendendo como dentista. Sem ele, você administra a conta e pode definir a sua função depois.">
          <Input value={form.cro} onChange={(e) => set('cro', e.target.value)} placeholder="CRO-SP 12345" />
        </Field>
        <Field label="Senha" hint="Pelo menos 10 caracteres, com letras e números.">
          <PasswordInput value={form.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" required minLength={10} />
        </Field>
        <Field label="Repita a senha">
          <PasswordInput value={form.confirm} onChange={(e) => set('confirm', e.target.value)} autoComplete="new-password" required />
        </Field>
        <TermsCheck checked={accept} onChange={setAccept} />
        <ErrorAlert error={error} />
        <Button type="submit" variant="primary" size="lg" block busy={busy} busyLabel="Criando a conta…">Criar conta e começar</Button>
      </form>
      <p className="auth-switch">Já usa o Fichaclin? <Link to="/">Entrar</Link></p>
    </AuthFrame>
  );
}
