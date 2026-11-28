import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { post } from '../lib/api';
import { useSession } from '../lib/session';
import { BrandMark, Icon } from '../components/Icon';
import { ToothIcon, type ToothState } from '../components/Tooth';
import { AppearanceMenu } from '../components/AppearanceControls';
import { Button, ErrorAlert, Field, Input, PasswordInput, usePageTitle } from '../components/ui';

/** Cores fixas da prévia (ela é sempre clara sobre o painel petróleo, em qualquer tema). */
const SHOW_COLORS = {
  higido: '#ffffff', contorno: '#8b979a', carie: '#c8372d', restaurado: '#2e6cc9', tratamento_canal: '#7346c2', coroa: '#b7790f', ausente: '#24313a',
};

const SHOW_TEETH: [number, ToothState | undefined][] = [
  [18, { status: 'ausente', faces: [] }], [17, undefined], [16, { status: 'restaurado', faces: ['O', 'D'] }], [15, undefined],
  [14, { status: 'carie', faces: ['O'] }], [13, undefined], [12, undefined], [11, { status: 'coroa', faces: [] }],
];

/** Prévia da própria interface (agenda, odontograma e registro assinado), montada com os mesmos elementos do sistema. */
function Showcase() {
  return (
    <div className="showcase" aria-hidden="true">
      <div className="show-card show-agenda">
        <h4>Hoje <small>3 confirmadas</small></h4>
        <div className="show-row"><time>08:30</time><div><b>Consulta de rotina</b><span>Dr. Rafael</span></div><span className="show-chip">Confirmada</span></div>
        <div className="show-row"><time>09:30</time><div><b>Restauração em resina</b><span>Dra. Helena</span></div><span className="show-chip">Confirmada</span></div>
        <div className="show-row"><time>11:30</time><div><b>Avaliação de canal</b><span>Dra. Helena</span></div><span className="show-chip wait">Aguardando</span></div>
      </div>
      <div className="show-card show-odonto">
        <h4>Odontograma <small>arcada superior direita</small></h4>
        <div className="show-teeth">
          {SHOW_TEETH.map(([n, s]) => <ToothIcon key={n} state={s} colors={SHOW_COLORS} tooth={n} />)}
        </div>
        <div className="show-legend">
          <span><i style={{ background: SHOW_COLORS.carie }} />Cárie</span>
          <span><i style={{ background: SHOW_COLORS.restaurado }} />Restauração</span>
          <span><i style={{ background: SHOW_COLORS.coroa }} />Coroa</span>
        </div>
      </div>
      <div className="show-card show-record">
        <h4>Evolução clínica <small>restauração 16</small></h4>
        <p style={{ color: '#46555a' }}>Restauração em resina composta classe II, faces O e D. Paciente orientada.</p>
        <div className="show-sign"><Icon name="shieldCheck" size={16} /> Assinado e íntegro <span className="hash">sha256 · 9f2c…41ab</span></div>
      </div>
    </div>
  );
}

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      {/* Aparência antes de entrar: modo e paleta, aplicados na hora e mantidos depois do login. */}
      <div className="auth-tools"><AppearanceMenu /></div>
      <section className="auth-brand" aria-label="Sobre o Fichaclin">
        <div className="auth-logo"><BrandMark size={30} /> Fichaclin</div>
        <div>
          <h1>Seu consultório mais organizado. Seu atendimento mais tranquilo.</h1>
          <p className="lede">Prontuário, odontograma, anamnese e agenda num só lugar, com cada registro assinado e guardado com segurança.</p>
        </div>
        <Showcase />
        <ul className="brand-points">
          <li><Icon name="shieldCheck" size={16} /> Dados de cada consultório isolados</li>
          <li><Icon name="download" size={16} /> Exportação completa a qualquer momento</li>
        </ul>
      </section>
      <div>
        <header className="auth-mobile-head">
          <div className="auth-logo"><BrandMark size={26} /> Fichaclin</div>
          <p>Seu consultório mais organizado. Seu atendimento mais tranquilo.</p>
        </header>
        <div className="auth-panel">
          <main className="auth-card">{children}</main>
        </div>
      </div>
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

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/login', { email, password });
      await refresh();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <div className="intro">
        <h1>Entrar</h1>
        <p>Use o e-mail cadastrado no consultório.</p>
      </div>
      <form className="stack" onSubmit={submit} noValidate={false}>
        <Field label="E-mail">
          <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <div className="stack" style={{ gap: 6 }}>
          <Field label="Senha">
            <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          <Link to="/esqueci-senha" style={{ fontSize: 13, alignSelf: 'flex-end' }}>Esqueci minha senha</Link>
        </div>
        <ErrorAlert error={error} />
        <Button type="submit" variant="primary" size="lg" block busy={busy} busyLabel="Entrando…">Entrar</Button>
      </form>
      <p className="auth-switch">
        Ainda não usa o Fichaclin? <Link to="/cadastro">Comece o teste grátis de 7 dias</Link>
      </p>
      <p className="auth-foot">Uso restrito a profissionais e colaboradores de consultórios contratantes, maiores de 18 anos.</p>
    </AuthFrame>
  );
}
