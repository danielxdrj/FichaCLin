import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { api, del, post, put } from '../lib/api';
import { formatDate, formatDateTime, initials, PLAN_LABEL, SECURITY_EVENT_LABEL } from '../lib/format';
import { maskPhone } from '../lib/mask';
import { useSession } from '../lib/session';
import { DEFAULT_APPEARANCE, sameAppearance, useAppearance, type Appearance } from '../lib/appearance';
import { CLINIC_COLORS, clinicColorHex } from '../lib/clinic-identity';
import { MenuPicker, ModePicker, PalettePicker } from '../components/AppearanceControls';
import { Icon } from '../components/Icon';
import {
  Button, Card, ConfirmDialog, ErrorAlert, Field, Input, Modal, PageHead, PasswordInput, Section, Segmented, Select, Skeleton, Status, Toggle, useToast,
} from '../components/ui';
import { RecoveryCodes, TwoFactorSetup } from '../components/TwoFactorSetup';
import { ExportAllButton } from '../components/ExportAll';
import { TemplateEditorPage } from './TemplateEditor';

/**
 * Configurações = administração do consultório e da própria conta. As abas aparecem conforme a permissão,
 * e cada rota da API valida a permissão de novo (a interface não é barreira de segurança).
 * Pessoas, funções e acessos ficam no Workspace do Master (Usuários e acessos), não aqui.
 */
const TABS: { key: string; label: string; perm?: string }[] = [
  { key: 'consultorio', label: 'Consultório' },
  { key: 'anamnese', label: 'Modelo de anamnese', perm: 'anamnesis:template' },
  { key: 'conta', label: 'Minha conta' },
  { key: 'seguranca', label: 'Segurança' },
  { key: 'aparencia', label: 'Aparência' },
  { key: 'automacoes', label: 'Automações', perm: 'clinic:manage' },
  { key: 'plano', label: 'Plano' },
];

export function SettingsPage() {
  const { tab = 'consultorio' } = useParams();
  const { can } = useSession();
  const tabs = TABS.filter((t) => !t.perm || can(t.perm));
  const current = tabs.find((t) => t.key === tab) ? tab : 'consultorio';
  return (
    <>
      <PageHead title="Configurações" subtitle="Administração do consultório e da sua conta." />
      <nav className="tabs" aria-label="Seções de configurações">
        {tabs.map((t) => (
          <NavLink key={t.key} to={`/configuracoes/${t.key}`} className={() => `tab ${current === t.key ? 'active' : ''}`}
            aria-current={current === t.key ? 'page' : undefined}>{t.label}</NavLink>
        ))}
      </nav>
      {current === 'consultorio' && <ClinicTab />}
      {current === 'anamnese' && <TemplateEditorPage />}
      {current === 'conta' && <AccountTab />}
      {current === 'seguranca' && <SecurityTab />}
      {current === 'aparencia' && <AppearanceTab />}
      {current === 'automacoes' && <AutomationsTab />}
      {current === 'plano' && <PlanTab />}
    </>
  );
}

/** 07 — Dados do controlador (REQ-31) e aceite do DPA (REQ-02). */
function ClinicTab() {
  const { can, writable, refresh } = useSession();
  const toast = useToast();
  const editable = can('clinic:manage') && writable;
  const [c, setC] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [dpa, setDpa] = useState<{ body: string; title: string; version: number } | null>(null);
  const [dpaBusy, setDpaBusy] = useState(false);

  const load = useCallback(() => { api('/clinic').then(setC).catch(setError); }, []);
  useEffect(load, [load]);

  if (!c) return error ? <ErrorAlert error={error} /> : <Skeleton lines={8} />;
  const set = (k: string, v: unknown) => setC({ ...c, [k]: v });
  const setAddr = (k: string, v: string) => setC({ ...c, address: { ...c.address, [k]: v } });

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await put('/clinic', c);
      toast.show('Dados do consultório salvos');
      await refresh();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function acceptDpa() {
    setDpaBusy(true);
    try {
      await post('/clinic/dpa/accept', { documentId: c.dpa.id });
      setDpa(null);
      toast.show('DPA aceito em nome do consultório');
      load();
    } catch (err) {
      setError(err);
    } finally {
      setDpaBusy(false);
    }
  }

  return (
    <form className="grid-2" onSubmit={save}>
      <div className="stack">
        <Card title="Dados do consultório">
          {!can('clinic:manage') && <p className="subtle" style={{ marginBottom: 12 }}>Só um Master da conta altera estes dados.</p>}
          <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }}>
            <div className="form-grid">
              <Field className="col-6" label="Nome fantasia *" hint="Aparece no menu e nos documentos exportados."><Input value={c.name ?? ''} onChange={(e) => set('name', e.target.value)} required /></Field>
              <Field className="col-6" label="Razão social"><Input value={c.legalName ?? ''} onChange={(e) => set('legalName', e.target.value)} /></Field>
              <Field className="col-4" label="CNPJ"><Input value={c.cnpj ?? ''} onChange={(e) => set('cnpj', e.target.value)} /></Field>
              <Field className="col-4" label="Telefone"><Input value={c.phone ?? ''} inputMode="tel" onChange={(e) => set('phone', maskPhone(e.target.value))} /></Field>
              <Field className="col-4" label="E-mail"><Input type="email" value={c.email ?? ''} onChange={(e) => set('email', e.target.value)} /></Field>
              <Field className="col-8" label="Responsável técnico"><Input value={c.techLeadName ?? ''} onChange={(e) => set('techLeadName', e.target.value)} /></Field>
              <Field className="col-4" label="CRO do responsável"><Input value={c.techLeadCro ?? ''} onChange={(e) => set('techLeadCro', e.target.value)} /></Field>
              <Field className="col-3" label="CEP"><Input value={c.address?.cep ?? ''} onChange={(e) => setAddr('cep', e.target.value)} /></Field>
              <Field className="col-6" label="Rua"><Input value={c.address?.street ?? ''} onChange={(e) => setAddr('street', e.target.value)} /></Field>
              <Field className="col-3" label="Número"><Input value={c.address?.number ?? ''} onChange={(e) => setAddr('number', e.target.value)} /></Field>
              <Field className="col-4" label="Bairro"><Input value={c.address?.district ?? ''} onChange={(e) => setAddr('district', e.target.value)} /></Field>
              <Field className="col-6" label="Cidade"><Input value={c.address?.city ?? ''} onChange={(e) => setAddr('city', e.target.value)} /></Field>
              <Field className="col-2" label="UF"><Input value={c.address?.state ?? ''} maxLength={2} onChange={(e) => setAddr('state', e.target.value.toUpperCase())} /></Field>
              <Field className="col-12" label="Base legal para lembretes de consulta"
                hint="Decisão do consultório (controlador). O Fichaclin apenas registra a escolha.">
                <Select value={c.reminderLegalBasis ?? ''} onChange={(e) => set('reminderLegalBasis', e.target.value || null)}
                  options={[['', 'Não definido'], ['tutela_saude', 'Tutela da saúde (parte do atendimento)'], ['consentimento', 'Consentimento do paciente']]} />
              </Field>
            </div>
          </fieldset>
          {editable && (
            <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
              <Button type="submit" variant="primary" busy={busy} busyLabel="Salvando…">Salvar alterações</Button>
            </div>
          )}
          <div style={{ marginTop: 12 }}><ErrorAlert error={error} /></div>
        </Card>
      </div>
      <div className="stack">
        <Card title="Acordo de Tratamento de Dados (DPA)">
          {!c.dpa ? <p className="muted">Nenhum DPA publicado.</p> : (
            <div className="stack">
              <div className="row wrap">
                {c.dpa.acceptedAt
                  ? <Status tone="ok">Aceito por {c.dpa.acceptedBy} em {formatDate(c.dpa.acceptedAt)}</Status>
                  : <Status tone="warn">Aguardando aceite</Status>}
                <span className="subtle">Versão {c.dpa.version}</span>
              </div>
              <p className="subtle">Define o Fichaclin como operador e o consultório como controlador dos dados dos pacientes.</p>
              <div>
                <button type="button" className="btn btn-sm" onClick={async () => setDpa(await api('/legal/dpa'))}>
                  {c.dpa.acceptedAt || !can('clinic:manage') ? 'Ler o DPA' : 'Ler e aceitar o DPA'}
                </button>
              </div>
            </div>
          )}
        </Card>
        <ClinicIdentityCard clinicName={c.name || 'Consultório'} />
      </div>
      {dpa && (
        <Modal title={`${dpa.title} (versão ${dpa.version})`} wide onClose={() => setDpa(null)} footer={<>
          <button type="button" className="btn" data-close onClick={() => setDpa(null)}>Fechar</button>
          {!c.dpa?.acceptedAt && can('clinic:manage') && (
            <Button variant="primary" busy={dpaBusy} onClick={acceptDpa}>Aceitar em nome do consultório</Button>
          )}
        </>}>
          <div className="legal-doc" style={{ maxHeight: '55vh' }}>{dpa.body.replace(/\*\*/g, '')}</div>
        </Modal>
      )}
    </form>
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
 * Segurança: 2FA opcional por usuário (com códigos de recuperação) e opção do Master de exigir 2FA
 * de toda a equipe. Divergência documentada em relação ao PDF (REQ-24).
 * `personalOnly` (Workspace · Minha conta): só a parte da própria pessoa, sem a política do consultório.
 */
export function SecurityTab({ personalOnly = false }: { personalOnly?: boolean }) {
  const { me, can: canIn, refresh } = useSession();
  const can = useCallback((perm: string) => !personalOnly && canIn(perm), [personalOnly, canIn]);
  const toast = useToast();
  const [enabling, setEnabling] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  const [regenCode, setRegenCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [requireMfa, setRequireMfa] = useState<boolean | null>(null);
  const [confirmPolicy, setConfirmPolicy] = useState<boolean | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const loadAccount = useCallback(() => { api<Account>('/account').then(setAccount).catch(() => {}); }, []);
  useEffect(() => {
    if (can('clinic:manage')) api('/clinic').then((c) => setRequireMfa(c.requireMfa)).catch(setError);
    loadAccount();
  }, [can, loadAccount]);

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
        {can('clinic:manage') && requireMfa !== null && (
          <Card title="Política do consultório">
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <div style={{ flex: 1 }}>
                <strong>Exigir verificação em duas etapas de toda a equipe</strong>
                <p className="subtle">
                  Vale a partir da próxima entrada de cada pessoa; ninguém é desconectado agora. Quem ainda não ativou cadastra o
                  aplicativo ao entrar. Recomendado antes de usar o Fichaclin com dados reais de pacientes.
                </p>
                {!enabled && !requireMfa && (
                  <p className="subtle" style={{ color: 'var(--warning)' }}>Ative a verificação na sua conta antes de exigir da equipe.</p>
                )}
              </div>
              <Toggle label="Exigir verificação em duas etapas" checked={requireMfa} disabled={!enabled && !requireMfa} onChange={(v) => setConfirmPolicy(v)} />
            </div>
          </Card>
        )}
        <div className="alert info" role="note">
          <span>Registros clínicos assinados sem a verificação ficam marcados como "assinatura simples"; com ela, como "simples com verificação em duas etapas".</span>
        </div>
      </div>
      {confirmPolicy !== null && (
        <ConfirmDialog
          title={confirmPolicy ? 'Exigir de toda a equipe' : 'Deixar de exigir'}
          message={confirmPolicy
            ? 'Na próxima entrada, cada pessoa da equipe vai precisar do código do aplicativo. Quem não tem o aplicativo configurado faz o cadastro nessa hora.'
            : 'A verificação volta a ser opcional para cada pessoa. Quem já ativou continua usando.'}
          confirmLabel={confirmPolicy ? 'Exigir' : 'Deixar de exigir'}
          busy={busy === 'policy'}
          onCancel={() => setConfirmPolicy(null)}
          onConfirm={async () => {
            const v = confirmPolicy;
            await run('policy', async () => { await put('/clinic/security', { requireMfa: v }); setRequireMfa(v); },
              v ? 'O consultório agora exige a verificação' : 'A verificação deixou de ser obrigatória');
            setConfirmPolicy(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * Aparência PESSOAL: modo, paleta e posição do menu. Fica na conta da pessoa (vale em qualquer computador)
 * e não muda nada para o restante da equipe. A identidade do consultório fica na aba Consultório.
 * `personalOnly` (Workspace · Minha conta): sem o atalho para a aba Consultório, que é do Sistema.
 */
export function AppearanceTab({ personalOnly = false }: { personalOnly?: boolean }) {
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
        {personalOnly ? <span /> : (
          <p className="subtle">
            Logotipo e cor da marca do consultório valem para toda a equipe e ficam em{' '}
            <Link to="/configuracoes/consultorio">Configurações › Consultório</Link>.
          </p>
        )}
        <button type="button" className="btn btn-ghost" disabled={isDefault} onClick={() => change(DEFAULT_APPEARANCE)}>
          Voltar ao padrão
        </button>
      </div>
    </div>
  );
}

/**
 * Identidade INSTITUCIONAL do consultório (Master da conta; recurso do plano): logotipo e cor da marca.
 * Aparecem para toda a equipe no monograma do menu e nos prontuários exportados; não mudam as cores da
 * interface de ninguém (essas são escolha pessoal, em Aparência).
 */
function ClinicIdentityCard({ clinicName }: { clinicName: string }) {
  const { me, can, writable, refresh } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const cur = me?.current;
  const branding = Boolean(cur?.features.includes('branding'));
  const canBrand = branding && can('clinic:manage') && writable;

  async function setBrandColor(key: string | null) {
    setBusy('color');
    setError(null);
    try {
      await put('/clinic/appearance', { accentColor: key });
      await refresh();
      toast.show(key ? 'Cor da marca atualizada' : 'Cor da marca removida');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    setError(null);
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return setError(new Error('Use uma imagem PNG, JPEG ou WebP.'));
    if (file.size > 512 * 1024) return setError(new Error('O logotipo deve ter no máximo 512 KB.'));
    setBusy('logo');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
        r.readAsDataURL(file);
      });
      await put('/clinic/logo', { dataUrl });
      await refresh();
      toast.show('Logotipo enviado');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function removeLogo() {
    setBusy('remove');
    try {
      await del('/clinic/logo');
      await refresh();
      setConfirmRemove(false);
      toast.show('Logotipo removido');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  const brandKey = cur?.accentColor ?? null;
  const brandHex = clinicColorHex(brandKey);

  return (
    <Card title="Identidade visual do consultório">
      <div className="stack" style={{ gap: 16 }}>
        <p className="subtle">
          Vale para toda a equipe: aparece no menu e nos prontuários exportados e impressos. Não muda as cores da
          interface, que cada pessoa escolhe em Aparência.
        </p>
        {!branding ? (
          <div className="alert info" role="note"><span>A identidade visual não está incluída no plano atual do consultório. Fale com o suporte.</span></div>
        ) : (
          <>
            <div className="identity-preview" aria-hidden="true">
              <div className={`clinic-mark${cur?.logoVersion ? ' has-logo' : ''}`}
                style={!cur?.logoVersion && brandHex ? { background: brandHex, color: '#ffffff' } : undefined}>
                {cur?.logoVersion ? <img src={`/api/clinic/logo?v=${cur.logoVersion}`} alt="" /> : initials(clinicName)}
              </div>
              <strong>{clinicName}</strong>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <h3>Logotipo</h3>
              <div className="row" style={{ alignItems: 'center' }}>
                <div className="logo-preview">
                  {cur?.logoVersion ? <img src={`/api/clinic/logo?v=${cur.logoVersion}`} alt="Logotipo atual do consultório" /> : 'Sem logotipo'}
                </div>
                <div className="stack" style={{ gap: 6 }}>
                  <span className="subtle">PNG, JPEG ou WebP, até 512 KB. Fundo transparente fica melhor.</span>
                  {canBrand && (
                    <div className="row wrap">
                      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" id="logo-file"
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }} />
                      <Button icon="upload" busy={busy === 'logo'} onClick={() => fileRef.current?.click()}>{cur?.logoVersion ? 'Trocar' : 'Enviar logotipo'}</Button>
                      {cur?.logoVersion && <button type="button" className="btn btn-ghost" onClick={() => setConfirmRemove(true)}>Remover</button>}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <h3>Cor da marca</h3>
              <div className="swatches" role="group" aria-label="Cor da marca do consultório">
                {CLINIC_COLORS.map((c) => (
                  <button key={c.key} type="button" className="swatch" aria-pressed={brandKey === c.key} disabled={!canBrand || busy === 'color'}
                    onClick={() => setBrandColor(c.key)}>
                    <i style={{ background: c.hex }} aria-hidden="true" />{c.label}
                  </button>
                ))}
              </div>
              {canBrand && brandKey && (
                <div><button type="button" className="btn-link" disabled={busy === 'color'} onClick={() => setBrandColor(null)}>Usar sem cor da marca</button></div>
              )}
            </div>
            {!can('clinic:manage') && <p className="subtle">Só um Master da conta altera a identidade do consultório.</p>}
          </>
        )}
        <ErrorAlert error={error} />
      </div>
      {confirmRemove && (
        <ConfirmDialog title="Remover logotipo" message="O menu e os documentos exportados voltam a mostrar o nome do consultório."
          confirmLabel="Remover" danger busy={busy === 'remove'} onConfirm={removeLogo} onCancel={() => setConfirmRemove(false)} />
      )}
    </Card>
  );
}

interface AutomationItem {
  automation: string; channel: 'email' | 'whatsapp'; enabled: boolean; updatedAt: string | null; providerReady: boolean;
  lastRunAt: string | null; sent30d: number; failed30d: number;
}
interface AutomationRun {
  id: number; status: 'enviado' | 'falhou' | 'ignorado'; recipient: string; detail: string | null; createdAt: string;
  patientId: string | null; patientName: string | null; eventId: string | null; eventTitle: string | null; eventStartsAt: string | null;
}
const CHANNEL_LABEL = { email: 'e-mail', whatsapp: 'WhatsApp' } as const;
const RUN_TONE = { enviado: 'ok', falhou: 'bad', ignorado: 'off' } as const;
const RUN_LABEL = { enviado: 'Enviado', falhou: 'Falhou', ignorado: 'Não enviado' } as const;

/**
 * Automações (plano Max): lembrete de consulta por e-mail e por WhatsApp, ligado ou desligado de forma geral.
 * Só recebe quem autorizou "lembretes e novidades" na ficha. Cada canal mostra o histórico de envios, que leva
 * à consulta na agenda. Sem provedor de envio configurado, nada é enviado (e a tela diz isso).
 */
function AutomationsTab() {
  const { writable } = useSession();
  const toast = useToast();
  const [data, setData] = useState<{ available: boolean; items: AutomationItem[] } | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(() => { api('/automations').then(setData).catch(setError); }, []);
  useEffect(load, [load]);

  useEffect(() => {
    if (!history) return;
    setRuns(null);
    api(`/automations/lembrete_consulta/${history}/runs?limit=100`).then((r) => setRuns(r.runs)).catch(setError);
  }, [history]);

  async function toggle(item: AutomationItem, enabled: boolean) {
    setBusy(item.channel);
    setError(null);
    try {
      await put(`/automations/${item.automation}/${item.channel}`, { enabled });
      toast.show(`Lembrete por ${CHANNEL_LABEL[item.channel]} ${enabled ? 'ativado' : 'desativado'}`);
      load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  if (!data) return error ? <ErrorAlert error={error} /> : <Skeleton lines={6} />;
  if (!data.available) {
    return (
      <Section title="Automações" description="Lembretes automáticos de consulta por e-mail e WhatsApp.">
        <div className="alert info" role="note">
          <span>As automações fazem parte do plano <strong>Max</strong>. Para contratar, <Link to="/suporte?novo=contratar">fale com o suporte</Link>.</span>
        </div>
      </Section>
    );
  }

  return (
    <div className="stack" style={{ gap: 28 }}>
      <Section title="Lembrete de consulta"
        description="Enviado antes de cada consulta ou retorno, só para pacientes que autorizaram receber lembretes e novidades na ficha. Desligar aqui para o envio para todos os pacientes.">
        <div className="automation-list">
          {data.items.map((item) => (
            <div key={item.channel} className={`automation-card${history === item.channel ? ' open' : ''}`}>
              <div className="automation-head">
                <span className="automation-icon" aria-hidden="true"><Icon name={item.channel === 'email' ? 'message' : 'phone'} size={18} /></span>
                <div className="automation-text">
                  <strong>Por {CHANNEL_LABEL[item.channel]}</strong>
                  {item.providerReady
                    ? <Status tone={item.enabled ? 'ok' : 'off'}>{item.enabled ? 'Ativo' : 'Desativado'}</Status>
                    : <Status tone="warn">{item.enabled ? 'Ativo, aguardando o provedor de envio' : 'Provedor de envio ainda não configurado'}</Status>}
                  <small>
                    {item.lastRunAt ? `Último envio em ${formatDateTime(item.lastRunAt)}. ` : 'Nenhum envio ainda. '}
                    Nos últimos 30 dias: {item.sent30d} {item.sent30d === 1 ? 'enviado' : 'enviados'}{item.failed30d ? `, ${item.failed30d} com falha` : ''}.
                  </small>
                </div>
                <Toggle label={`Lembrete de consulta por ${CHANNEL_LABEL[item.channel]}`} checked={item.enabled}
                  disabled={!writable || busy === item.channel} onChange={(v) => toggle(item, v)} />
              </div>
              <button type="button" className="btn-link automation-history-btn" aria-expanded={history === item.channel}
                onClick={() => setHistory(history === item.channel ? null : item.channel)}>
                {history === item.channel ? 'Ocultar histórico' : 'Ver histórico de envios'}
              </button>
              {history === item.channel && (
                !runs ? <Skeleton rows lines={3} /> : runs.length === 0 ? <p className="muted">Nenhum envio registrado por {CHANNEL_LABEL[item.channel]}.</p> : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead><tr><th>Data e hora</th><th>Paciente</th><th>Destino</th><th>Consulta</th><th>Situação</th></tr></thead>
                      <tbody>
                        {runs.map((r) => (
                          <tr key={r.id}>
                            <td className="tnum" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(r.createdAt)}</td>
                            <td>{r.patientId ? <Link to={`/pacientes/${r.patientId}`}>{r.patientName}</Link> : '—'}</td>
                            <td className="subtle">{r.recipient}</td>
                            <td>{r.eventId && r.eventStartsAt
                              ? <Link to={`/agenda?data=${new Date(r.eventStartsAt).toLocaleDateString('en-CA')}&evento=${r.eventId}`}>{formatDateTime(r.eventStartsAt)}</Link>
                              : '—'}</td>
                            <td><Status tone={RUN_TONE[r.status]}>{RUN_LABEL[r.status]}</Status>{r.detail && <small className="subtle" style={{ display: 'block' }}>{r.detail}</small>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>
          ))}
        </div>
        <ErrorAlert error={error} />
      </Section>
    </div>
  );
}

/** 13 — Plano e período de teste. Fim do teste ou inadimplência = somente leitura, com exportação liberada (REQ-32). */
function PlanTab() {
  const { me, can } = useSession();
  const toast = useToast();
  const cur = me?.current;
  if (!cur) return null;
  const expired = cur.suspensionReason === 'trial_expired';
  const label: Record<string, ['ok' | 'info' | 'bad' | 'warn', string]> = {
    trial: ['info', 'Teste grátis'],
    active: ['ok', 'Ativo'],
    suspended: expired ? ['bad', 'Teste encerrado (somente leitura)'] : ['bad', 'Suspenso por inadimplência (somente leitura)'],
  };
  const [tone, text] = label[cur.billingStatus ?? 'suspended'] ?? ['warn', 'Indefinida'];
  return (
    <div className="stack" style={{ gap: 28 }}>
      <Section title="Assinatura">
        <div className="panel panel-pad">
          <dl className="kv">
            <dt>Situação</dt><dd><Status tone={tone}>{text}</Status></dd>
            <dt>Plano</dt><dd>{cur.plan ? PLAN_LABEL[cur.plan] ?? cur.plan : '—'}</dd>
            {cur.billingStatus === 'trial' && cur.trialEndsAt && (
              <><dt>Teste grátis</dt><dd>{cur.trialDaysLeft === 0 ? 'Termina hoje' : `Faltam ${cur.trialDaysLeft} ${cur.trialDaysLeft === 1 ? 'dia' : 'dias'}`}, até {formatDateTime(cur.trialEndsAt)}</dd></>
            )}
            {expired && cur.trialEndsAt && (<><dt>Teste encerrado em</dt><dd>{formatDateTime(cur.trialEndsAt)}</dd></>)}
          </dl>
          {cur.billingStatus === 'suspended' && (
            <p className="muted" style={{ marginTop: 12 }}>
              O consultório está em modo somente leitura. Nenhum dado foi apagado: a consulta, a exportação e o suporte continuam disponíveis.
            </p>
          )}
        </div>
      </Section>

      <Section title={cur.billingStatus === 'active' ? 'Seus dados' : 'Continuar ou levar os dados'}
        description="Os dados são do consultório. Você decide se continua no Fichaclin ou leva todos os prontuários com você.">
        <div className="form-grid">
          <div className="col-6 panel panel-pad stack" style={{ gap: 10 }}>
            <h3>Continuar com o Fichaclin</h3>
            <p className="muted">A contratação é feita com a equipe do Fichaclin, pelo suporte. Os valores e as condições são combinados no atendimento.</p>
            <div><Link className="btn btn-primary" to="/suporte?novo=contratar">Falar com o suporte</Link></div>
          </div>
          <div className="col-6 panel panel-pad stack" style={{ gap: 10 }}>
            <h3>Exportar todos os dados</h3>
            <p className="muted">
              Um arquivo com os prontuários de todos os pacientes, ativos e inativos: planilha de índice, dados estruturados e versão para impressão.
            </p>
            <p className="subtle">O prontuário deve ser guardado por no mínimo 20 anos (Lei 13.787/2018), mesmo se você deixar de usar o sistema.</p>
            {can('export') && can('clinical:read')
              ? <div><ExportAllButton scope="all" label="Exportar todos os pacientes" onDone={(n) => toast.show(`${n} ${n === 1 ? 'prontuário exportado' : 'prontuários exportados'}`)} /></div>
              : <p className="subtle">Peça a um Master da conta ou a um(a) dentista para exportar.</p>}
          </div>
        </div>
      </Section>
    </div>
  );
}
