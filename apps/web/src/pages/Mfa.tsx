import { useState, type FormEvent } from 'react';
import { post } from '../lib/api';
import { useSession } from '../lib/session';
import { TwoFactorSetup } from '../components/TwoFactorSetup';
import { Button, ErrorAlert, Field, Input, usePageTitle } from '../components/ui';
import { AuthFrame } from './Login';

/**
 * Passo do 2FA no login. Só aparece quando o usuário ativou o 2FA (e o dispositivo não está
 * lembrado) ou quando um consultório dele exige 2FA — aí, se ainda não cadastrou, cadastra aqui.
 * Sem o celular, a pessoa entra com um código de recuperação (cada um vale uma vez).
 */
export function MfaPage() {
  usePageTitle('Verificação em duas etapas');
  const { me, refresh } = useSession();
  const needsSetup = !me?.mfa.enabled;
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function cancel() {
    await post('/auth/logout').catch(() => {});
    await refresh();
  }

  async function submitRecovery(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/2fa/recover', { code });
      await refresh();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <div className="intro">
        <h1>Verificação em duas etapas</h1>
        <p>
          {needsSetup
            ? 'Seu consultório exige a verificação em duas etapas. Cadastre o Fichaclin no seu aplicativo autenticador.'
            : recovery
              ? 'Digite um dos códigos de recuperação que você guardou ao ativar a verificação.'
              : 'Digite o código de 6 dígitos do seu aplicativo autenticador.'}
        </p>
      </div>
      {recovery ? (
        <form className="stack" onSubmit={submitRecovery}>
          <Field label="Código de recuperação" hint="Formato XXXXX-XXXXX. Depois de usado, ele não vale mais.">
            <Input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" autoFocus required />
          </Field>
          <ErrorAlert error={error} />
          <Button type="submit" variant="primary" size="lg" block busy={busy}>Entrar com o código</Button>
          <button type="button" className="btn btn-ghost" onClick={() => { setRecovery(false); setError(null); }}>Usar o aplicativo</button>
        </form>
      ) : (
        <>
          <TwoFactorSetup setupNeeded={needsSetup} onDone={refresh} />
          {!needsSetup && (
            <button type="button" className="btn-link" style={{ alignSelf: 'flex-start' }} onClick={() => setRecovery(true)}>
              Sem acesso ao celular? Use um código de recuperação
            </button>
          )}
        </>
      )}
      <p className="auth-switch"><button type="button" className="btn-link" onClick={cancel}>Voltar para a entrada</button></p>
    </AuthFrame>
  );
}
