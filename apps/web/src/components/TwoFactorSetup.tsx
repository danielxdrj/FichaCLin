import { useEffect, useRef, useState, type FormEvent } from 'react';
import { post } from '../lib/api';
import { Button, ErrorAlert, Field, Input, Loading } from './ui';

/** Códigos de recuperação mostrados uma única vez, com cópia e download em texto. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = `Códigos de recuperação do Fichaclin (cada um vale uma vez):\n\n${codes.join('\n')}\n`;
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fichaclin-codigos-de-recuperacao.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  return (
    <div className="stack">
      <div className="alert warning" role="note">
        <span>
          <strong>Guarde estes códigos agora.</strong> Se perder o celular, cada código permite entrar uma vez sem o aplicativo.
          Eles não aparecem de novo.
        </span>
      </div>
      <div className="recovery-codes" aria-label="Códigos de recuperação">
        {codes.map((c) => <span key={c}>{c}</span>)}
      </div>
      <div className="row wrap">
        <Button icon="copy" onClick={async () => { await navigator.clipboard?.writeText(text).catch(() => {}); setCopied(true); }}>
          {copied ? 'Copiados' : 'Copiar'}
        </Button>
        <Button icon="download" onClick={download}>Baixar .txt</Button>
        <span className="spacer" />
        <Button variant="primary" onClick={onDone}>Já guardei os códigos</Button>
      </div>
    </div>
  );
}

/**
 * Cadastro do autenticador por QR code + confirmação com o primeiro código.
 * Usado no login (quando exigido) e em Configurações · Segurança. Ao ativar, mostra os códigos de recuperação.
 */
export function TwoFactorSetup({ onDone, onCancel, setupNeeded }: { onDone: () => void; onCancel?: () => void; setupNeeded: boolean }) {
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  // Uma única chamada de setup (o StrictMode executa efeitos duas vezes em desenvolvimento).
  const requested = useRef(false);
  useEffect(() => {
    if (setupNeeded && !requested.current) {
      requested.current = true;
      post('/auth/2fa/setup').then(setSetup).catch(setError);
    }
  }, [setupNeeded]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await post<{ recoveryCodes?: string[] }>('/auth/2fa/verify', { code, rememberDevice: remember });
      if (r.recoveryCodes?.length) setCodes(r.recoveryCodes);
      else onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;

  return (
    <div className="stack">
      {setupNeeded && !setup && !error && <Loading label="Gerando o QR code…" />}
      {setupNeeded && setup && (
        <div className="stack" style={{ alignItems: 'center', gap: 8 }}>
          <p className="muted" style={{ textAlign: 'center' }}>
            Abra o aplicativo autenticador (Google Authenticator, Microsoft Authenticator, Authy) e leia o QR code.
          </p>
          <img src={setup.qr} alt="QR code para cadastrar o Fichaclin no aplicativo autenticador" width={200} height={200}
            style={{ borderRadius: 8, background: '#fff', padding: 6, border: '1px solid var(--neutral-border)' }} />
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowKey(!showKey)}>
            {showKey ? 'Ocultar a chave' : 'Não consegue ler? Digite a chave'}
          </button>
          {showKey && <span className="mono">{setup.secret}</span>}
        </div>
      )}
      <form className="stack" onSubmit={submit}>
        <Field label={setupNeeded ? 'Código de 6 dígitos mostrado no aplicativo' : 'Código do aplicativo autenticador'}>
          <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus required />
        </Field>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>Não pedir o código neste dispositivo por 90 dias</span>
        </label>
        <ErrorAlert error={error} />
        <div className="row">
          {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancelar</button>}
          <Button type="submit" variant="primary" style={{ flex: 1 }} disabled={code.length !== 6} busy={busy}>
            {setupNeeded ? 'Ativar verificação' : 'Confirmar'}
          </Button>
        </div>
        {setupNeeded && onCancel && (
          <p className="subtle">Nada muda até você confirmar o código. Se cancelar, a verificação continua desativada.</p>
        )}
      </form>
    </div>
  );
}
