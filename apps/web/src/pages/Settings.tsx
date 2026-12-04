import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { api, post, put } from '../lib/api';
import { formatDateTime, SECURITY_EVENT_LABEL } from '../lib/format';
import { useSession } from '../lib/session';
import { DEFAULT_APPEARANCE, sameAppearance, useAppearance, type Appearance } from '../lib/appearance';
import { MenuPicker, ModePicker, PalettePicker } from '../components/AppearanceControls';
import { Button, Card, ErrorAlert, Field, Input, PageHead, PasswordInput, Section, Skeleton, Status, useToast } from '../components/ui';
import { RecoveryCodes, TwoFactorSetup } from '../components/TwoFactorSetup';
import { TemplateEditorPage } from './TemplateEditor';

/**
 * Configurações do Sistema = o que é de cada pessoa (conta, segurança, aparência) e o modelo de anamnese usado no
 * atendimento. As abas aparecem conforme a permissão, e cada rota da API valida a permissão de novo (a interface
 * não é barreira de segurança). A gestão da conta e de cada clínica (pessoas e acessos, dados e identidade,
 * automações, auditoria, assinatura) fica no Workspace do Master, não aqui.
 */
const TABS: { key: string; label: string; perm?: string }[] = [
  { key: 'conta', label: 'Minha conta' },
  { key: 'seguranca', label: 'Segurança' },
  { key: 'aparencia', label: 'Aparência' },
  { key: 'anamnese', label: 'Modelo de anamnese', perm: 'anamnesis:template' },
];

export function SettingsPage() {
  const { tab = 'conta' } = useParams();
  const { can } = useSession();
  const tabs = TABS.filter((t) => !t.perm || can(t.perm));
  const current = tabs.find((t) => t.key === tab) ? tab : 'conta';
  return (
    <>
      <PageHead title="Configurações" subtitle="Sua conta, a segurança do seu acesso e as preferências de uso." />
      <nav className="tabs" aria-label="Seções de configurações">
        {tabs.map((t) => (
          <NavLink key={t.key} to={`/configuracoes/${t.key}`} className={() => `tab ${current === t.key ? 'active' : ''}`}
            aria-current={current === t.key ? 'page' : undefined}>{t.label}</NavLink>
        ))}
      </nav>
      {current === 'conta' && <AccountTab />}
      {current === 'seguranca' && <SecurityTab />}
      {current === 'aparencia' && <AppearanceTab />}
      {current === 'anamnese' && <TemplateEditorPage />}
    </>
  );
}

interface Account {
  profile: { name: string; email: string; cro: string | null };
  security: { mfaEnabled: boolean; recoveryCodesLeft: number; trustedDevices: number; activeSessions: number };
  events: { event: string; ip: string | null; createdAt: string; userAgent: string | null }[];
}

/** Minha conta: nome, CRO, troca de senha, sessões e atividade de segurança da própria conta. */
export function AccountTab() {
  const { refresh } = useSession();
  const toast = useToast();
  const [acc, setAcc] = useState<Account | null>(null);
  const [profile, setProfile] = useState({ name: '', cro: '' });
  const [pwd, setPwd] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pwdError, setPwdError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      const a = await api<Account>('/account');
      setAcc(a);
      setProfile({ name: a.profile.name, cro: a.profile.cro ?? '' });
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!acc) return error ? <ErrorAlert error={error} /> : <Skeleton lines={8} />;

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setBusy('profile');
    setError(null);
    try {
      await put('/account/profile', { name: profile.name, cro: profile.cro || null });
      toast.show('Dados atualizados');
      await Promise.all([load(), refresh()]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setPwdError(null);
    if (pwd.next !== pwd.confirm) return setPwdError(new Error('A nova senha e a confirmação não são iguais.'));
    setBusy('pwd');
    try {
      const r = await post<{ otherSessionsClosed: number }>('/account/password', { currentPassword: pwd.current, newPassword: pwd.next });
      setPwd({ current: '', next: '', confirm: '' });
      toast.show(r.otherSessionsClosed ? `Senha trocada. ${r.otherSessionsClosed} outra(s) sessão(ões) encerrada(s).` : 'Senha trocada');
      await load();
    } catch (err) {
      setPwdError(err);
    } finally {
      setBusy(null);
    }
  }

  async function closeOthers() {
    setBusy('sessions');
    try {
      const r = await post<{ closed: number }>('/account/sessions/revoke-others');
      toast.show(r.closed ? `${r.closed} sessão(ões) encerrada(s)` : 'Não havia outras sessões abertas');
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid-2">
      <div className="stack">
        <Card title="Seus dados">
          <form className="stack" onSubmit={saveProfile}>
            <Field label="E-mail de acesso" hint="Para trocar o e-mail, fale com o suporte."><Input value={acc.profile.email} disabled /></Field>
            <Field label="Nome completo"><Input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} required /></Field>
            <Field label="CRO" hint="Sai nos registros clínicos que você assinar daqui em diante; os já assinados não mudam.">
              <Input value={profile.cro} onChange={(e) => setProfile({ ...profile, cro: e.target.value })} placeholder="CRO-SP 12345" />
            </Field>
            <ErrorAlert error={error} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button type="submit" variant="primary" busy={busy === 'profile'} busyLabel="Salvando…">Salvar</Button>
            </div>
          </form>
        </Card>
        <Card title="Trocar senha">
          <form className="stack" onSubmit={changePassword}>
            <Field label="Senha atual"><PasswordInput autoComplete="current-password" value={pwd.current} onChange={(e) => setPwd({ ...pwd, current: e.target.value })} required /></Field>
            <Field label="Nova senha" hint="Pelo menos 10 caracteres, com letras e números.">
              <PasswordInput autoComplete="new-password" value={pwd.next} onChange={(e) => setPwd({ ...pwd, next: e.target.value })} required />
            </Field>
            <Field label="Repita a nova senha"><PasswordInput autoComplete="new-password" value={pwd.confirm} onChange={(e) => setPwd({ ...pwd, confirm: e.target.value })} required /></Field>
            <p className="subtle">Ao trocar a senha, as outras sessões abertas são encerradas e os dispositivos lembrados voltam a pedir o código.</p>
            <ErrorAlert error={pwdError} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button type="submit" variant="primary" busy={busy === 'pwd'} busyLabel="Trocando…">Trocar senha</Button>
            </div>
          </form>
        </Card>
      </div>
      <div className="stack">
        <Card title="Sessões">
          <p className="muted" style={{ marginBottom: 12 }}>
            {acc.security.activeSessions} {acc.security.activeSessions === 1 ? 'sessão aberta (esta)' : 'sessões abertas, contando esta'}.
            Cada sessão dura até 12 horas.
          </p>
          <Button busy={busy === 'sessions'} disabled={acc.security.activeSessions <= 1} onClick={closeOthers}>Encerrar as outras sessões</Button>
        </Card>
        <Card title="Atividade recente da conta">
          {acc.events.length === 0 ? <p className="muted">Nenhum evento ainda.</p> : (
            <div className="mini-list">
              {acc.events.map((e, i) => (
                <div key={i}>
                  {SECURITY_EVENT_LABEL[e.event] ?? e.event}
                  <small>{formatDateTime(e.createdAt)}{e.ip ? `, IP ${e.ip}` : ''}</small>
                </div>
              ))}
            </div>
          )}
          <p className="subtle" style={{ marginTop: 10 }}>Se algo aqui não foi você, troque a senha e encerre as outras sessões.</p>
        </Card>
      </div>
    </div>
  );
}

/**
 * Segurança da PRÓPRIA pessoa: 2FA opcional por usuário, com códigos de recuperação (divergência documentada em
 * relação ao PDF, REQ-24). Exigir a verificação de toda a equipe é decisão do Master, na clínica (Workspace).
 */
export function SecurityTab() {
  const { me, refresh } = useSession();
  const toast = useToast();
  const [enabling, setEnabling] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  const [regenCode, setRegenCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const loadAccount = useCallback(() => { api<Account>('/account').then(setAccount).catch(() => {}); }, []);
  useEffect(() => { loadAccount(); }, [loadAccount]);

  async function run(key: string, fn: () => Promise<unknown>, done: string) {
    setError(null);
    setBusy(key);
    try {
      await fn();
      toast.show(done);
      await refresh();
      loadAccount();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  const enabled = Boolean(me?.mfa.enabled);

  return (
    <div className="grid-2">
      <div className="stack">
        <Card title={<>Verificação em duas etapas {enabled ? <Status tone="ok">Ativada</Status> : <Status tone="warn">Desativada</Status>}</>}>
          {codes ? <RecoveryCodes codes={codes} onDone={() => setCodes(null)} /> : (
            <>
              {!enabled && !enabling && (
                <div className="stack">
                  <p className="muted">Além da senha, a entrada passa a pedir um código do seu celular. Recomendado para quem acessa prontuários.</p>
                  <div><Button variant="primary" onClick={() => setEnabling(true)}>Ativar verificação</Button></div>
                </div>
              )}
              {!enabled && enabling && (
                <TwoFactorSetup setupNeeded onCancel={() => setEnabling(false)}
                  onDone={() => { setEnabling(false); toast.show('Verificação em duas etapas ativada'); refresh(); loadAccount(); }} />
              )}
              {enabled && (
                <div className="stack">
                  <p className="muted">
                    O código é pedido na entrada, exceto nos dispositivos marcados para não pedir de novo
                    ({me?.mfa.trustedDevices ?? 0} {me?.mfa.trustedDevices === 1 ? 'lembrado' : 'lembrados'}).
                  </p>
                  <div>
                    <Button disabled={!me?.mfa.trustedDevices} busy={busy === 'devices'}
                      onClick={() => run('devices', () => post('/auth/trusted-devices/revoke'), 'Dispositivos esquecidos')}>
                      Esquecer todos os dispositivos
                    </Button>
                  </div>
                  <div className="divider" />
                  <h3>Códigos de recuperação</h3>
                  <p className="muted">
                    {account ? `${account.security.recoveryCodesLeft} de 10 ainda disponíveis.` : ''} Use quando estiver sem o celular. Gerar novos invalida os anteriores.
                  </p>
                  <div className="row wrap" style={{ alignItems: 'flex-end' }}>
                    <Field label="Código atual do aplicativo">
                      <Input inputMode="numeric" maxLength={6} value={regenCode} onChange={(e) => setRegenCode(e.target.value.replace(/\D/g, ''))} style={{ width: 160 }} />
                    </Field>
                    <Button disabled={regenCode.length !== 6} busy={busy === 'regen'}
                      onClick={async () => {
                        setBusy('regen');
                        setError(null);
                        try {
                          const r = await post<{ recoveryCodes: string[] }>('/auth/2fa/recovery-codes', { code: regenCode });
                          setRegenCode('');
                          setCodes(r.recoveryCodes);
                          loadAccount();
                        } catch (err) {
                          setError(err);
                        } finally {
                          setBusy(null);
                        }
                      }}>Gerar novos códigos</Button>
                  </div>
                  <div className="divider" />
                  <div className="row wrap" style={{ alignItems: 'flex-end' }}>
                    <Field label="Para desativar, informe um código atual">
                      <Input inputMode="numeric" maxLength={6} value={disableCode} onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, ''))} style={{ width: 160 }} />
                    </Field>
                    <Button variant="danger" disabled={disableCode.length !== 6} busy={busy === 'disable'}
                      onClick={() => run('disable', async () => { await post('/auth/2fa/disable', { code: disableCode }); setDisableCode(''); }, 'Verificação em duas etapas desativada')}>
                      Desativar
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
          <div style={{ marginTop: 12 }}><ErrorAlert error={error} /></div>
        </Card>
      </div>
      <div className="stack">
        <div className="alert info" role="note">
          <span>Registros clínicos assinados sem a verificação ficam marcados como "assinatura simples"; com ela, como "simples com verificação em duas etapas".</span>
        </div>
        {Boolean(me?.masterOf.length) && (
          <p className="subtle">
            Para exigir a verificação de toda a equipe de uma clínica, abra <Link to="/workspace/clinicas">Workspace › Clínicas</Link>, aba Segurança.
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Aparência PESSOAL: modo, paleta e posição do menu. Fica na conta da pessoa (vale em qualquer computador)
 * e não muda nada para o restante da equipe. A identidade de cada clínica (logotipo e cor da marca) é do Master,
 * na clínica (Workspace).
 */
export function AppearanceTab() {
  const { me } = useSession();
  const { appearance, theme, update } = useAppearance();
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<unknown>(null);
  const isDefault = sameAppearance(appearance, DEFAULT_APPEARANCE);

  async function change(patch: Partial<Appearance>) {
    setError(null);
    setStatus('saving');
    try {
      await update(patch);
      setStatus('saved');
    } catch (err) {
      setStatus('idle');
      setError(err);
    }
  }

  return (
    <div className="stack appearance-settings" style={{ gap: 28 }}>
      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <p className="muted" style={{ maxWidth: '70ch' }}>
          Escolhas só suas: valem em qualquer computador em que você entrar e não mudam nada para o restante da equipe.
        </p>
        <span className="subtle" role="status" aria-live="polite">
          {status === 'saving' ? 'Salvando…' : status === 'saved' ? 'Salvo na sua conta' : ''}
        </span>
      </div>

      <Section title="Modo" description="Sistema acompanha a configuração de claro ou escuro do computador ou do celular.">
        <div className="row wrap">
          <ModePicker value={appearance.mode} onChange={(mode) => change({ mode })} />
          {appearance.mode === 'system' && <span className="subtle">Agora: {theme === 'dark' ? 'escuro' : 'claro'}.</span>}
        </div>
      </Section>

      <Section title="Paleta" description="Cores dos botões, links, seleções e destaques. O fundo continua neutro e as cores de aviso (sucesso, alerta e erro) não mudam.">
        <PalettePicker value={appearance.palette} onChange={(palette) => change({ palette })} />
      </Section>

      <Section title="Menu" description="Onde fica o menu em telas grandes. No celular, ele sempre abre pelo botão de menu.">
        <MenuPicker value={appearance.menu} onChange={(menu) => change({ menu })} />
      </Section>

      <ErrorAlert error={error} />
      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <p className="subtle">
          Logotipo e cor da marca de cada clínica valem para toda a equipe e são definidos por um Master da conta
          {me?.masterOf.length ? <>, em <Link to="/workspace/clinicas">Workspace › Clínicas</Link></> : null}.
        </p>
        <button type="button" className="btn btn-ghost" disabled={isDefault} onClick={() => change(DEFAULT_APPEARANCE)}>
          Voltar ao padrão
        </button>
      </div>
    </div>
  );
}
