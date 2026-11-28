import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { post } from '../lib/api';
import { formatDate, ROLE_LABEL } from '../lib/format';
import { useSession } from '../lib/session';
import { Button, ErrorAlert, Field, Input, Loading, PasswordInput, Segmented, usePageTitle } from '../components/ui';
import { AuthFrame } from './Login';
import { TermsCheck } from './Signup';

interface InviteInfo {
  clinicName: string;
  role: string;
  email: string;
  name: string | null;
  cro: string | null;
  expiresAt: string;
  status: 'pendente' | 'aceito' | 'revogado' | 'expirado';
}

/**
 * O token do convite vem no fragmento do link (/convite#<token>): o navegador não o envia ao servidor, então ele
 * não fica em log. Guardado em memória e retirado da barra de endereço assim que a página abre.
 */
const KEY = 'fichaclin-convite';
function takeToken(): string {
  const fromHash = window.location.hash.replace(/^#/, '');
  try {
    if (fromHash) {
      window.history.replaceState(null, '', window.location.pathname);
      sessionStorage.setItem(KEY, fromHash); // sobrevive ao login no meio do caminho (mesma aba)
      return fromHash;
    }
    return sessionStorage.getItem(KEY) ?? '';
  } catch {
    return fromHash;
  }
}
function forgetToken() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* armazenamento indisponível */
  }
}

/**
 * Convite para entrar na equipe de um consultório (link de uso único gerado pelo proprietário).
 * Quem não tem conta cria a própria senha; quem já tem entra com ela e aceita. O dono nunca define senha.
 * A tela oferece os dois caminhos (não revela se o e-mail já tem conta).
 */
export function InvitePage() {
  usePageTitle('Convite');
  const [token] = useState(takeToken);
  const { me, refresh } = useSession();
  const navigate = useNavigate();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'nova' | 'existente'>('nova');
  const [form, setForm] = useState({ name: '', cro: '', password: '', confirm: '' });
  const [loginPassword, setLoginPassword] = useState('');
  const [accept, setAccept] = useState(false);

  useEffect(() => {
    if (!token) {
      setError(new Error('Link de convite incompleto. Abra o link recebido de novo.'));
      return;
    }
    post<InviteInfo>('/invitations/lookup', { token })
      .then((r) => {
        setInfo(r);
        setForm((f) => ({ ...f, name: r.name ?? '', cro: r.cro ?? '' }));
      })
      .catch(setError);
  }, [token]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  /** Concluído: sai da página do convite antes de recarregar a sessão (2FA exigido aparece em seguida). */
  async function finish() {
    forgetToken();
    navigate('/', { replace: true });
    await refresh();
  }

  const acceptAsMe = () =>
    run(async () => {
      await post('/invitations/accept', { token });
      await finish();
    });

  const register = (e: FormEvent) => {
    e.preventDefault();
    if (form.password !== form.confirm) return setError(new Error('As senhas digitadas não são iguais.'));
    if (!accept) return setError(new Error('Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.'));
    run(async () => {
      await post('/invitations/register', { token, name: form.name, cro: form.cro || null, password: form.password, acceptTerms: true });
      await finish();
    });
  };

  const signIn = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      await post('/auth/login', { email: info!.email, password: loginPassword });
      await refresh();
      setBusy(false);
    });
  };

  async function logout() {
    await post('/auth/logout').catch(() => {});
    await refresh();
  }

  const header = info && (
    <div className="intro">
      <h1>Convite para {info.clinicName}</h1>
      <p>Você foi convidado(a) como <strong>{ROLE_LABEL[info.role] ?? info.role}</strong>. Convite para {info.email}, válido até {formatDate(info.expiresAt)}.</p>
    </div>
  );

  let body;
  if (!info && !error) body = <Loading />;
  else if (!info) body = <><div className="intro"><h1>Convite</h1></div><ErrorAlert error={error} /></>;
  else if (info.status !== 'pendente') {
    body = (
      <>
        {header}
        <div className="alert warning" role="alert">
          <span>{info.status === 'aceito' ? 'Este convite já foi usado.' : 'Este convite expirou ou foi cancelado. Peça um novo link a quem convidou você.'}</span>
        </div>
      </>
    );
  } else if (me) {
    const mine = me.user.email === info.email;
    body = (
      <>
        {header}
        {mine ? (
          <div className="stack">
            <p className="muted">Você está conectado(a) como {me.user.name}. Ao aceitar, {info.clinicName} aparece na sua lista de consultórios.</p>
            <ErrorAlert error={error} />
            <Button variant="primary" size="lg" block busy={busy} onClick={acceptAsMe}>Aceitar convite</Button>
          </div>
        ) : (
          <div className="stack">
            <div className="alert warning" role="alert"><span>Este convite é para {info.email}, mas você está conectado(a) como {me.user.email}.</span></div>
            <Button onClick={logout}>Sair e entrar com {info.email}</Button>
          </div>
        )}
      </>
    );
  } else {
    body = (
      <>
        {header}
        <Segmented label="Como você quer continuar" value={mode} onChange={(m) => { setMode(m); setError(null); }}
          options={[['nova', 'Criar minha conta'], ['existente', 'Já uso o Fichaclin']]} />
        {mode === 'existente' ? (
          <form className="stack" onSubmit={signIn}>
            <p className="muted">Entre com a senha da sua conta para aceitar o convite.</p>
            <Field label="E-mail"><Input value={info.email} disabled /></Field>
            <Field label="Senha"><PasswordInput autoComplete="current-password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} required autoFocus /></Field>
            <ErrorAlert error={error} />
            <Button type="submit" variant="primary" size="lg" block busy={busy} busyLabel="Entrando…">Entrar e continuar</Button>
            <Link to="/esqueci-senha" style={{ fontSize: 13 }}>Esqueci minha senha</Link>
          </form>
        ) : (
          <form className="stack" onSubmit={register}>
            <Field label="E-mail"><Input value={info.email} disabled /></Field>
            <Field label="Seu nome completo"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" required autoFocus /></Field>
            {(info.role === 'dentist' || info.role === 'owner') && (
              <Field label={info.role === 'dentist' ? 'CRO' : 'CRO (se você atende)'} hint="Aparece nos registros clínicos que você assinar.">
                <Input value={form.cro} onChange={(e) => setForm({ ...form, cro: e.target.value })} placeholder="CRO-SP 12345" required={info.role === 'dentist'} />
              </Field>
            )}
            <Field label="Crie sua senha" hint="Pelo menos 10 caracteres, com letras e números. Só você conhece esta senha.">
              <PasswordInput autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
            </Field>
            <Field label="Repita a senha">
              <PasswordInput autoComplete="new-password" value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} required />
            </Field>
            <TermsCheck checked={accept} onChange={setAccept} />
            <ErrorAlert error={error} />
            <Button type="submit" variant="primary" size="lg" block busy={busy} busyLabel="Criando a conta…">Criar conta e entrar</Button>
          </form>
        )}
      </>
    );
  }

  return <AuthFrame>{body}</AuthFrame>;
}
