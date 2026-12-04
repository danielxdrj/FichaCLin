import { useId, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { post } from '../lib/api';
import { useSession } from '../lib/session';
import { Icon } from '../components/Icon';
import { AppearanceMenu } from '../components/AppearanceControls';
import { Button, ErrorAlert, PasswordInput, usePageTitle } from '../components/ui';

/**
 * Foto opcional do fundo da tela de entrada. Para usar: coloque UM arquivo em src/assets/entrada/
 * com o nome consultorio.webp (ou .jpg/.png), de uso licenciado. Sem o arquivo, vale só o fundo gráfico
 * da paleta (nenhuma requisição a mais e nenhum erro no console).
 */
const PHOTO = Object.values(
  import.meta.glob<string>('../assets/entrada/consultorio.{webp,jpg,jpeg,png,avif}', { eager: true, import: 'default', query: '?url' }),
)[0];

const BENEFITS: [icon: string, label: ReactNode][] = [
  ['calendar', <>Agendamentos{' '}<br />inteligentes</>],
  ['users', <>Gestão de{' '}<br />pacientes</>],
  ['barChart', <>Relatórios{' '}<br />completos</>],
  ['shieldCheck', <>Segurança{' '}<br />e confiabilidade</>],
];

/** Dente em traço da identidade: contorno na cor do texto do painel e um detalhe na cor de destaque da paleta. */
function BrandTooth({ size }: { size: number }) {
  return (
    <svg className="brand-tooth" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path className="t-body" d="M24 10.2c-2.6-2.3-6-3.1-8.6-2.3-4.3 1.4-5.2 6-4.3 10.3.7 3.4 2.1 5.2 2.6 8.6.7 4.3 1.4 9.3 3.6 9.3s2.6-5.3 3.5-8.7c.5-1.7 1.9-1.7 2.4 0 .9 3.4 1.3 8.7 3.5 8.7s2.9-5 3.6-9.3c.5-3.4 1.9-5.2 2.6-8.6.9-4.3 0-8.9-4.3-10.3-2.6-.8-6 0-8.6 2.3z" />
      <path className="t-accent" d="M28.4 8.3c2.4-.3 5 .3 6.6 2.4" />
    </svg>
  );
}

/**
 * Moldura das telas de entrada (login, cadastro, convite, 2FA e redefinição de senha).
 * Toda a cor vem dos tokens da paleta e do modo (styles/tokens.css): nenhum componente testa o tema.
 */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className={`auth${PHOTO ? ' has-photo' : ''}`} style={PHOTO ? ({ '--auth-photo': `url("${PHOTO}")` } as CSSProperties) : undefined}>
      <div className="auth-backdrop" aria-hidden="true">
        <svg className="auth-curves" viewBox="0 0 1440 900" preserveAspectRatio="none" focusable="false">
          <path className="c-top" d="M0 0h300C250 70 140 120 0 135z" />
          <path className="c-top-line" d="M0 160C150 140 270 80 330 0" />
          <path className="c-bottom" d="M0 790c260-40 560-10 860 40 220 37 420 30 580-20V900H0z" />
          <path className="c-bottom-line" d="M0 760c280-45 600-12 900 38 210 35 390 32 540-12" />
          <path className="c-corner" d="M1440 560c-90 60-170 180-210 340h210z" />
        </svg>
      </div>
      {/* Aparência antes de entrar: modo e paleta, aplicados na hora e mantidos depois do login. */}
      <div className="auth-tools"><AppearanceMenu /></div>

      <section className="auth-brand" aria-label="Sobre o Fichaclin">
        <div className="auth-logo">
          <BrandTooth size={72} />
          <span className="auth-logo-rule" aria-hidden="true" />
          <span className="auth-logo-text">
            <span className="auth-logo-name">Ficha<span>clin</span></span>
            <span className="auth-logo-tag">Gestão Odontológica</span>
          </span>
        </div>
        <div className="auth-pitch">
          <h1>Sua clínica<br /> mais organizada,<br /> <em>mais eficiente.</em></h1>
          <p className="lede">Gerencie agendamentos, pacientes, financeiro e muito mais, em um só lugar.</p>
        </div>
        <ul className="auth-benefits">
          {BENEFITS.map(([icon, label]) => (
            <li key={icon}><Icon name={icon} size={30} /><span>{label}</span></li>
          ))}
        </ul>
      </section>

      <div className="auth-panel">
        <main className="auth-card">
          <div className="auth-card-badge" aria-hidden="true"><BrandTooth size={40} /></div>
          {children}
          <p className="auth-card-sign">Fichaclin • Sistema de Gestão Odontológica</p>
        </main>
      </div>

      <footer className="auth-footer">
        <span className="auth-secure"><Icon name="shieldCheck" size={20} /> Conexão segura • Seus dados protegidos</span>
        <span className="auth-legal">Uso restrito a profissionais e colaboradores de consultórios contratantes, maiores de 18 anos.</span>
      </footer>
    </div>
  );
}

/** 01 — Login. Bloqueio após tentativas inválidas e limite de requisições ficam na API (REQ-25). */
export function LoginPage() {
  usePageTitle('Entrar');
  const { refresh } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Desmarcado: a sessão termina ao fechar o navegador (indicado para computadores compartilhados).
  const [remember, setRemember] = useState(false);
  const ids = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/login', { email, password, remember });
      await refresh();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <div className="intro">
        <h1>Acesse o sistema</h1>
        <p>Informe suas credenciais para continuar.</p>
      </div>
      <form className="auth-form" onSubmit={submit}>
        <div className="auth-field">
          <label className="sr-only" htmlFor={`${ids}-email`}>E-mail</label>
          <Icon name="mail" size={20} />
          <input id={`${ids}-email`} className="input" type="email" autoComplete="username" placeholder="E-mail"
            value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </div>
        <div className="auth-field">
          <label className="sr-only" htmlFor={`${ids}-senha`}>Senha</label>
          <Icon name="lock" size={20} />
          <PasswordInput id={`${ids}-senha`} autoComplete="current-password" placeholder="Senha"
            value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        <div className="auth-row">
          <label className="auth-remember">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Lembrar meu acesso
          </label>
          <Link to="/esqueci-senha">Esqueci minha senha?</Link>
        </div>
        <ErrorAlert error={error} />
        <Button type="submit" variant="primary" size="lg" block busy={busy} busyLabel="Entrando…">
          <Icon name="logIn" size={20} /> Entrar
        </Button>
      </form>
      <p className="auth-switch">
        Ainda não usa o Fichaclin? <Link to="/cadastro">Comece o teste grátis de 7 dias</Link>
      </p>
    </AuthFrame>
  );
}
