import { Link, Navigate, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { useSession } from '../../lib/session';
import { lastAccount, rememberAccount, rememberArea } from '../../lib/area';
import { Icon } from '../../components/Icon';
import { Shell } from '../../components/Shell';
import { Button, Card, PageHead, Status, useToast, usePageTitle } from '../../components/ui';

/**
 * MODO VISUALIZAÇÃO: quem acabou de se cadastrar (conta sem plano e sem unidade) conhece o Sistema antes de
 * escolher o plano. Tudo aqui é exemplo fixo, montado na própria tela: nada vem da API nem é gravado. Qualquer ação
 * (cadastrar, agendar, registrar) leva aos planos, onde a pessoa testa grátis ou assina.
 */

interface SamplePatient { id: string; name: string; age: number; phone: string; last: string; next: string | null; tag?: string }
const PATIENTS: SamplePatient[] = [
  { id: 'exemplo-1', name: 'Ana Exemplo Souza', age: 34, phone: '(21) 99999-0001', last: 'há 12 dias', next: 'Hoje, 09:00', tag: 'Ortodontia' },
  { id: 'exemplo-2', name: 'Bruno Exemplo Lima', age: 52, phone: '(21) 99999-0002', last: 'há 3 meses', next: 'Hoje, 10:30' },
  { id: 'exemplo-3', name: 'Carla Exemplo Dias', age: 27, phone: '(21) 99999-0003', last: 'há 6 dias', next: 'Hoje, 14:00', tag: 'Implante' },
  { id: 'exemplo-4', name: 'Daniel Exemplo Rocha', age: 9, phone: '(21) 99999-0004', last: 'há 1 mês', next: 'Amanhã, 08:30', tag: 'Odontopediatria' },
  { id: 'exemplo-5', name: 'Elisa Exemplo Prado', age: 61, phone: '(21) 99999-0005', last: 'há 2 semanas', next: null },
  { id: 'exemplo-6', name: 'Fábio Exemplo Nunes', age: 45, phone: '(21) 99999-0006', last: 'ontem', next: 'Sexta, 16:00' },
];

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'off';
const TODAY: { time: string; end: string; patient: string; what: string; tone: Tone; status: string }[] = [
  { time: '09:00', end: '09:40', patient: 'exemplo-1', what: 'Manutenção do aparelho', tone: 'ok', status: 'Atendido' },
  { time: '10:30', end: '11:30', patient: 'exemplo-2', what: 'Avaliação e limpeza', tone: 'info', status: 'Confirmado' },
  { time: '14:00', end: '15:00', patient: 'exemplo-3', what: 'Retorno do implante', tone: 'warn', status: 'Aguardando confirmação' },
  { time: '16:30', end: '17:00', patient: 'exemplo-6', what: 'Restauração', tone: 'info', status: 'Confirmado' },
];
const patientOf = (id: string) => PATIENTS.find((p) => p.id === id)!;

/** Ação que, de verdade, gravaria algo: aqui avisa e leva aos planos. */
function useBlocked() {
  const toast = useToast();
  const navigate = useNavigate();
  return () => {
    toast.show('Escolha um plano para começar a usar o Fichaclin');
    rememberArea('workspace');
    navigate('/workspace/plano');
  };
}

export function PreviewApp() {
  const { me } = useSession();
  const blocked = useBlocked();
  if (!me) return null;
  const account = me.masterOf.find((a) => a.accountId === lastAccount() && a.planPending) ?? me.masterOf.find((a) => a.planPending) ?? me.masterOf[0];
  const name = account?.name ?? 'Fichaclin';
  const toPlans = () => { if (account) rememberAccount(account.accountId); };
  return (
    <Shell area="sistema"
      brand={{
        name, subtitle: 'Sistema · visualização', home: '/',
        mark: <div className="clinic-mark" aria-hidden="true"><Icon name="tooth" size={18} /></div>,
      }}
      nav={[
        { to: '/', icon: 'home', label: 'Início', end: true },
        { to: '/pacientes', icon: 'users', label: 'Pacientes' },
        { to: '/agenda', icon: 'calendar', label: 'Agenda' },
      ]}
      personal={[
        { to: '/workspace/conta', icon: 'user', label: 'Minha conta' },
        { to: '/workspace/conta/aparencia', icon: 'palette', label: 'Aparência' },
      ]}
      user={{ name: me.user.name, detail: me.user.email, role: `Master · ${name}` }}
      notices={
        <div className="notice-bar warning" role="status">
          <Icon name="eye" size={16} />
          <span><strong>Modo visualização.</strong> Os pacientes e consultas abaixo são exemplos. Para usar de verdade, escolha um plano e cadastre a clínica.</span>
          <span className="spacer" />
          <NavLink to="/workspace/plano" onClick={() => { toPlans(); rememberArea('workspace'); }}>Ver os planos</NavLink>
        </div>
      }>
      <Routes>
        <Route path="/" element={<PreviewHome name={me.user.name} onAction={blocked} />} />
        <Route path="/pacientes" element={<PreviewPatients onAction={blocked} />} />
        <Route path="/pacientes/:id" element={<PreviewRecord onAction={blocked} />} />
        <Route path="/agenda" element={<PreviewAgenda onAction={blocked} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}

function greeting(name: string) {
  const h = new Date().getHours();
  const parts = name.split(/\s+/);
  const short = /^dra?\.$/i.test(parts[0]) ? parts.slice(0, 2).join(' ') : parts[0];
  return `${h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'}, ${short}`;
}

function Day({ onAction }: { onAction: () => void }) {
  return (
    <div role="list">
      {TODAY.map((a) => {
        const p = patientOf(a.patient);
        return (
          <div key={a.time} role="listitem" className={`appt${a.status === 'Atendido' ? ' is-past' : ''}`}>
            <time>{a.time}<small>{a.end}</small></time>
            <div className="appt-main">
              <div className="appt-who"><Link to={`/pacientes/${p.id}`}>{p.name}</Link></div>
              <span>{a.what}</span>
            </div>
            <div className="appt-actions">
              <Status tone={a.tone}>{a.status}</Status>
              {a.status !== 'Atendido' && <Button size="sm" onClick={onAction}>Atendido</Button>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PreviewHome({ name, onAction }: { name: string; onAction: () => void }) {
  usePageTitle('Início');
  return (
    <>
      <div className="dash-greeting">
        <div>
          <h1>{greeting(name)}</h1>
          <p>{new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}, unidade de exemplo</p>
        </div>
        <div className="row wrap">
          <Button icon="userPlus" onClick={onAction}>Cadastrar paciente</Button>
          <Button variant="primary" icon="calendarPlus" onClick={onAction}>Agendar</Button>
        </div>
      </div>
      <div className="dash-grid">
        <section className="day-sheet" aria-labelledby="hoje-title">
          <div className="day-sheet-head">
            <h2 id="hoje-title">Agenda de hoje</h2>
            <Link to="/agenda">Abrir a agenda</Link>
          </div>
          <dl className="day-summary">
            <div><dt>Consultas</dt><dd>4</dd></div>
            <div><dt><i className="mark info" aria-hidden="true" />Confirmadas</dt><dd>2</dd></div>
            <div><dt><i className="mark warn" aria-hidden="true" />Aguardando confirmação</dt><dd>1</dd></div>
            <div><dt><i className="mark ok" aria-hidden="true" />Atendidas</dt><dd>1</dd></div>
            <div><dt><i className="mark bad" aria-hidden="true" />Faltas</dt><dd>0</dd></div>
          </dl>
          <Day onAction={onAction} />
        </section>
        <aside className="dash-side">
          <section className="panel">
            <div className="panel-head"><h2>Indicadores</h2></div>
            <dl className="figures">
              <div><dt>Pacientes ativos</dt><dd>128</dd></div>
              <div><dt>Novos em 30 dias</dt><dd>14</dd></div>
              <div><dt>Faltas em 30 dias</dt><dd>3</dd></div>
            </dl>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>Rascunhos para assinar (2)</h2></div>
            <div className="mini-list">
              <Link to="/pacientes/exemplo-1">Ana Exemplo Souza<small>Evolução criada hoje</small></Link>
              <Link to="/pacientes/exemplo-3">Carla Exemplo Dias<small>Odontograma criado ontem</small></Link>
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}

function PreviewPatients({ onAction }: { onAction: () => void }) {
  usePageTitle('Pacientes');
  const navigate = useNavigate();
  return (
    <>
      <PageHead title="Pacientes" subtitle="Cadastro, prontuário e histórico de cada paciente da unidade."
        actions={<Button variant="primary" icon="plus" onClick={onAction}>Novo paciente</Button>} />
      <div className="table-wrap">
        <table className="table" aria-label="Pacientes de exemplo">
          <thead><tr><th>Paciente</th><th>Telefone</th><th>Última visita</th><th>Próxima consulta</th></tr></thead>
          <tbody>
            {PATIENTS.map((p) => (
              <tr key={p.id} className="clickable" onClick={() => navigate(`/pacientes/${p.id}`)}>
                <td>
                  <Link to={`/pacientes/${p.id}`} className="primary" style={{ color: 'inherit' }} onClick={(e) => e.stopPropagation()}>{p.name}</Link>
                  <div className="subtle">{p.age} anos{p.tag ? ` · ${p.tag}` : ''}</div>
                </td>
                <td className="tnum">{p.phone}</td>
                <td className="muted">{p.last}</td>
                <td>{p.next ?? <span className="subtle">Sem consulta marcada</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function PreviewRecord({ onAction }: { onAction: () => void }) {
  const { id } = useParams();
  const p = PATIENTS.find((x) => x.id === id);
  usePageTitle(p?.name ?? 'Prontuário');
  if (!p) return <Navigate to="/pacientes" replace />;
  return (
    <>
      <PageHead crumb={<Link to="/pacientes">Pacientes</Link>} title={p.name}
        subtitle={`${p.age} anos · ${p.phone}${p.tag ? ` · ${p.tag}` : ''}`}
        actions={<>
          <Button icon="calendarPlus" onClick={onAction}>Agendar</Button>
          <Button variant="primary" icon="plus" onClick={onAction}>Registrar evolução</Button>
        </>} />
      <div className="stack" style={{ gap: 20, maxWidth: 880 }}>
        <Card title="Anamnese" actions={<Button size="sm" onClick={onAction}>Atualizar</Button>}>
          <dl className="kv">
            <dt>Alergias</dt><dd>Nenhuma informada</dd>
            <dt>Medicamentos em uso</dt><dd>Não</dd>
            <dt>Pressão arterial</dt><dd>Normal</dd>
            <dt>Queixa principal</dt><dd>Sensibilidade ao frio no lado esquerdo</dd>
          </dl>
        </Card>
        <Card title="Evolução clínica">
          <div className="mini-list">
            <div>Restauração em resina no dente 26<small>Assinada há 12 dias · Dra. Exemplo</small></div>
            <div>Profilaxia e orientação de higiene<small>Assinada há 3 meses · Dra. Exemplo</small></div>
            <div>Avaliação inicial e radiografia panorâmica<small>Assinada há 6 meses · Dra. Exemplo</small></div>
          </div>
        </Card>
        <Card title="Plano de tratamento">
          <dl className="kv">
            <dt>Dente 36</dt><dd>Tratamento de canal (a fazer)</dd>
            <dt>Dente 46</dt><dd>Coroa (a fazer)</dd>
            <dt>Dente 26</dt><dd>Restauração (feito)</dd>
          </dl>
        </Card>
      </div>
    </>
  );
}

function PreviewAgenda({ onAction }: { onAction: () => void }) {
  usePageTitle('Agenda');
  return (
    <>
      <PageHead title="Agenda" subtitle="Consultas, retornos e compromissos da unidade."
        actions={<Button variant="primary" icon="calendarPlus" onClick={onAction}>Nova consulta</Button>} />
      <section className="day-sheet" aria-labelledby="agenda-hoje" style={{ maxWidth: 880 }}>
        <div className="day-sheet-head"><h2 id="agenda-hoje">Hoje</h2></div>
        <Day onAction={onAction} />
      </section>
    </>
  );
}
