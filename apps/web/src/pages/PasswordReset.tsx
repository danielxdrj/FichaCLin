import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, post } from '../lib/api';
import { useSession } from '../lib/session';
import { Button, ErrorAlert, Field, Input, Loading, PasswordInput, usePageTitle } from '../components/ui';
import { AuthFrame } from './Login';

/**
 * "Esqueci minha senha". Sem provedor de e-mail configurado, a tela explica que o link é pedido ao suporte
 * (nada é simulado). Com provedor, a resposta é a mesma para qualquer e-mail (não revela quem tem conta).
 */
export function ForgotPasswordPage() {
  usePageTitle('Recuperar senha');
  const [emailRecovery, setEmailRecovery] = useState<boolean | null>(null);
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api<{ emailRecovery: boolean }>('/auth/password/options').then((r) => setEmailRecovery(r.emailRecovery)).catch(() => setEmailRecovery(false));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/password/forgot', { email });
      setSent(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <div className="intro">
        <h1>Recuperar senha</h1>
        <p>Você recebe um link de uso único para criar uma nova senha.</p>
      </div>
      {emailRecovery === null && <Loading />}
      {emailRecovery === false && (
        <div className="stack">
          <div className="alert info" role="note">
            <span>
              O envio do link por e-mail ainda não está ativo neste ambiente. Peça o link ao <strong>suporte do Fichaclin</strong>;
              ele confirma sua identidade pelo contato já cadastrado no consultório e envia um link válido por 24 horas.
            </span>
          </div>
          <p className="muted">Se você faz parte de uma equipe, quem administra a clínica (Master da conta) também pode abrir o pedido em Suporte.</p>
        </div>
      )}
      {emailRecovery && !sent && (
        <form className="stack" onSubmit={submit}>
          <Field label="E-mail da conta">
            <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </Field>
          <ErrorAlert error={error} />
          <Button type="submit" variant="primary" size="lg" block busy={busy} busyLabel="Enviando…">Enviar link</Button>
        </form>
      )}
      {sent && (
        <div className="alert success" role="status">
          <span>Se houver uma conta com <strong>{email}</strong>, o link chega em alguns minutos. Ele vale por 1 hora e pode ser usado uma vez.</span>
        </div>
      )}
      <p className="auth-switch"><Link to="/">Voltar para a entrada</Link></p>
    </AuthFrame>
  );
}

/** Criação da nova senha a partir do link (e-mail ou suporte). Ao concluir, todas as sessões da conta são encerradas. */
export function ResetPasswordPage() {
  usePageTitle('Nova senha');
  const navigate = useNavigate();
  const { refresh } = useSession();
  // Token no fragmento (#token=…), que o navegador não envia ao servidor; aceita também ?token= de links antigos.
  // A leitura não tem efeito colateral: o React pode rodar o inicializador duas vezes (StrictMode) e, se a
  // primeira já apagasse o token da barra de endereço, a segunda leria vazio e a tela diria "Link incompleto".
  const [token] = useState(
    () => new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token') ?? new URLSearchParams(window.location.search).get('token') ?? '',
  );
  // Depois de lido, o token sai da barra de endereço (e do histórico) para não ficar exposto.
  useEffect(() => {
    if (token) window.history.replaceState(null, '', window.location.pathname);
  }, [token]);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) return setError(new Error('As senhas digitadas não são iguais.'));
    setBusy(true);
    try {
      await post('/auth/password/reset', { token, password });
      setDone(true);
      await refresh();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <div className="intro">
        <h1>Criar nova senha</h1>
        <p>Depois de salvar, você entra de novo com a nova senha em todos os dispositivos.</p>
      </div>
      {!token && <div className="alert danger" role="alert">Link incompleto. Abra o link recebido de novo ou peça um novo.</div>}
      {token && !done && (
        <form className="stack" onSubmit={submit}>
          <Field label="Nova senha" hint="Pelo menos 10 caracteres, com letras e números.">
            <PasswordInput autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
          </Field>
          <Field label="Repita a nova senha">
            <PasswordInput autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
          </Field>
          <ErrorAlert error={error} />
          <Button type="submit" variant="primary" size="lg" block busy={busy} busyLabel="Salvando…">Salvar nova senha</Button>
        </form>
      )}
      {done && (
        <div className="stack">
          <div className="alert success" role="status"><span>Senha alterada. As sessões abertas foram encerradas.</span></div>
          <Button variant="primary" onClick={() => navigate('/', { replace: true })}>Entrar</Button>
        </div>
      )}
      <p className="auth-switch"><Link to="/">Voltar para a entrada</Link></p>
    </AuthFrame>
  );
}
