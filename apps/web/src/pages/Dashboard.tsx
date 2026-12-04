import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, patch, post } from '../lib/api';
import { ACTION_LABEL, formatDateTime, formatDayLabel, formatTime } from '../lib/format';
import { useSession } from '../lib/session';
import { Icon } from '../components/Icon';
import { Button, EmptyState, ErrorAlert, Skeleton, Status, useToast, usePageTitle } from '../components/ui';

interface Appt {
  id: string; kind: string; title: string; startsAt: string; endsAt: string; status: string;
  patientId: string | null; patientName: string | null; patientSocialName: string | null; professionalName: string | null;
}
interface Dashboard {
  agenda: { today: Record<string, number>; upcoming: Appt[]; noShows30: number } | null;
  patients: { active: number; new30: number; newToday: number } | null;
  clinical: { drafts: number; items: { id: string; patientId: string; patientName: string; kind: string; createdAt: string }[] } | null;
  support: { open: number; waiting: number };
  activity: { id: string; action: string; createdAt: string; userName: string | null; patientName: string | null; patientId: string | null }[] | null;
}
interface Onboarding { steps: { key: string; done: boolean }[]; done: number; total: number; dismissedAt: string | null }

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'off';
/** Situação do compromisso: tom, texto e ícone (o mesmo tom marca o contador do dia). */
const STATUS_TONE: Record<string, [Tone, string, string?]> = {
  agendado: ['warn', 'Aguardando confirmação', 'hourglass'],
  confirmado: ['info', 'Confirmado', 'calendarCheck'],
  concluido: ['ok', 'Atendido'],
  faltou: ['bad', 'Faltou'],
  cancelado: ['off', 'Cancelado'],
};

const STEPS: Record<string, { label: string; to: string }> = {
  clinic: { label: 'Complete os dados do consultório', to: '/workspace/clinicas' },
  professionals: { label: 'Informe o CRO de quem atende', to: '/configuracoes/conta' },
  team: { label: 'Convide a equipe', to: '/workspace/pessoas' },
  patient: { label: 'Cadastre o primeiro paciente', to: '/pacientes/novo' },
  anamnesis: { label: 'Registre a primeira anamnese', to: '/pacientes' },
  odontogram: { label: 'Preencha o primeiro odontograma', to: '/pacientes' },
  appointment: { label: 'Marque o primeiro compromisso', to: '/agenda?novo=1' },
};

function greeting(name: string) {
  const h = new Date().getHours();
  const hello = h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
  const parts = name.split(/\s+/);
  const short = /^dra?\.$/i.test(parts[0]) ? parts.slice(0, 2).join(' ') : parts[0];
  return `${hello}, ${short}`;
}

/** Os primeiros passos aparecem para quem é Master; os de gestão levam à clínica, no Workspace. */
function OnboardingPanel({ data, clinicId, onDismiss }: { data: Onboarding; clinicId: string; onDismiss: () => void }) {
  const pct = Math.round((data.done / data.total) * 100);
  const target = (key: string) => (key === 'clinic' ? `/workspace/clinicas/${clinicId}` : STEPS[key]?.to ?? '/');
  return (
    <section className="onboarding" aria-labelledby="onb-title">
      <div className="onboarding-head">
        <div>
          <h2 id="onb-title">Primeiros passos no Fichaclin</h2>
          <p className="muted" style={{ fontSize: 13 }}>{data.done} de {data.total} concluídos. Continue de onde parou; nada aqui é obrigatório.</p>
        </div>
        <button className="btn btn-sm btn-ghost" onClick={onDismiss}>Dispensar</button>
      </div>
      <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Progresso da configuração">
        <span style={{ width: `${pct}%` }} />
      </div>
      <ol className="steps">
        {data.steps.map((s) => (
          <li key={s.key}>
            {s.done ? (
              <span className="step-done"><Icon name="checkCircle" size={18} /> {STEPS[s.key]?.label}</span>
            ) : (
              <Link to={target(s.key)}>{STEPS[s.key]?.label}</Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Painel inicial: a folha do dia do consultório. Tudo vem do banco e respeita as permissões de quem vê. */
export function DashboardPage() {
  usePageTitle('Início');
  const { me, can, writable } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [data, setData] = useState<Dashboard | null>(null);
  const [today, setToday] = useState<Appt[] | null>(null);
  const [onb, setOnb] = useState<Onboarding | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo';

  const load = useCallback(async () => {
    try {
      const d = await api<Dashboard & { today: { start: string; end: string } }>(`/dashboard?tz=${encodeURIComponent(tz)}`);
      setData(d);
      if (d.agenda) {
        const r = await api<{ events: Appt[] }>(`/agenda?from=${encodeURIComponent(d.today.start)}&to=${encodeURIComponent(d.today.end)}`);
        setToday(r.events);
      }
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [tz]);

  useEffect(() => {
    load();
    if (can('clinic:manage')) api<Onboarding>('/onboarding').then(setOnb).catch(() => setOnb(null));
  }, [load, can]);

  async function setStatus(a: Appt, status: string, label: string) {
    setBusyId(a.id);
    try {
      await patch(`/agenda/${a.id}`, { status });
      toast.show(label);
      await load();
    } catch (err) {
      toast.show(err instanceof Error ? err.message : 'Não foi possível alterar', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function dismissOnboarding() {
    try {
      await post('/onboarding/dismiss', { dismissed: true });
      setOnb((o) => (o ? { ...o, dismissedAt: new Date().toISOString() } : o));
    } catch (err) {
      setError(err);
    }
  }

  if (!me?.current) return null;
  const clinicName = me.clinics.find((c) => c.id === me.current!.clinicId)?.name;
  const canWrite = can('patients:write') && writable;
  const now = Date.now();
  const nextDays = (data?.agenda?.upcoming ?? []).filter((a) => formatDayLabel(a.startsAt) !== 'Hoje');
  const t = data?.agenda?.today;

  return (
    <>
      <div className="dash-greeting">
        <div>
          <h1>{greeting(me.user.name)}</h1>
          <p>{new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}, {clinicName}</p>
        </div>
        {canWrite && (
          <div className="row wrap">
            <Button icon="userPlus" onClick={() => navigate('/pacientes/novo')}>Cadastrar paciente</Button>
            <Button variant="primary" icon="calendarPlus" onClick={() => navigate('/agenda?novo=1')}>Agendar</Button>
          </div>
        )}
      </div>

      {onb && !onb.dismissedAt && onb.done < onb.total && <OnboardingPanel data={onb} clinicId={me.current.clinicId} onDismiss={dismissOnboarding} />}
      <ErrorAlert error={error} />

      <div className="dash-grid">
        {data?.agenda !== null && (
          <section className="day-sheet" aria-labelledby="hoje-title">
            <div className="day-sheet-head">
              <h2 id="hoje-title">Agenda de hoje</h2>
              <Link to="/agenda">Abrir a agenda</Link>
            </div>
            {t && (
              <dl className="day-summary">
                <div><dt>Consultas</dt><dd>{t.total}</dd></div>
                <div><dt><i className="mark info" aria-hidden="true" />Confirmadas</dt><dd>{t.confirmed}</dd></div>
                <div><dt><i className="mark warn" aria-hidden="true" />Aguardando confirmação</dt><dd>{t.pending}</dd></div>
                <div><dt><i className="mark ok" aria-hidden="true" />Atendidas</dt><dd>{t.done}</dd></div>
                <div><dt><i className="mark bad" aria-hidden="true" />Faltas</dt><dd>{t.noShow}</dd></div>
              </dl>
            )}
            {!today ? (
              <div style={{ padding: '8px 20px' }}><Skeleton rows lines={4} /></div>
            ) : today.length === 0 ? (
              <EmptyState title="Nenhum compromisso hoje"
                action={canWrite ? <Button icon="calendarPlus" onClick={() => navigate('/agenda?novo=1')}>Agendar consulta</Button> : undefined}>
                A agenda do dia aparece aqui, com as ações de confirmar e registrar presença.
              </EmptyState>
            ) : (
              <div role="list">
                {today.map((a) => {
                  const [tone, label, icon] = STATUS_TONE[a.status] ?? ['off', a.status];
                  const isNow = new Date(a.startsAt).getTime() <= now && new Date(a.endsAt).getTime() > now && a.status !== 'cancelado';
                  const open = a.status === 'agendado' || a.status === 'confirmado';
                  // Presença e falta só fazem sentido para atendimento de paciente.
                  const attendable = Boolean(a.patientId) && (a.kind === 'consulta' || a.kind === 'retorno');
                  const who = a.patientSocialName || a.patientName;
                  return (
                    <div key={a.id} role="listitem" className={`appt${isNow ? ' is-now' : ''}${a.status === 'concluido' || a.status === 'faltou' ? ' is-past' : ''}`}>
                      <time dateTime={a.startsAt}>{formatTime(a.startsAt)}<small>{formatTime(a.endsAt)}</small></time>
                      <div className="appt-main">
                        <div className="appt-who">
                          {a.patientId && who ? <Link to={`/pacientes/${a.patientId}`}>{who}</Link> : <b>{a.title}</b>}
                          {isNow && <span className="now-tag">Em atendimento</span>}
                        </div>
                        <span>{a.patientId ? a.title : ''}{a.professionalName ? `${a.patientId ? ', ' : ''}${a.professionalName}` : ''}</span>
                      </div>
                      <div className="appt-actions">
                        {a.kind === 'lembrete' ? (
                          <span className="tag">Lembrete</span>
                        ) : (
                          <>
                            <Status tone={tone} icon={icon}>{label}</Status>
                            {canWrite && open && attendable && (
                              <>
                                {a.status === 'agendado' && (
                                  <Button size="sm" icon="check" busy={busyId === a.id} onClick={() => setStatus(a, 'confirmado', 'Consulta confirmada')}>Confirmar</Button>
                                )}
                                <Button size="sm" disabled={busyId === a.id} onClick={() => setStatus(a, 'concluido', 'Atendimento registrado')}>Atendido</Button>
                                <Button size="sm" variant="ghost" disabled={busyId === a.id} onClick={() => setStatus(a, 'faltou', 'Falta registrada')}>Faltou</Button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <aside className="dash-side">
          {data?.clinical && data.clinical.drafts > 0 && (
            <section className="panel">
              <div className="panel-head"><h2>Rascunhos para assinar ({data.clinical.drafts})</h2></div>
              <div className="mini-list">
                {data.clinical.items.map((d) => (
                  <Link key={d.id} to={`/pacientes/${d.patientId}/historico`}>
                    {d.patientName}
                    <small>{d.kind === 'odontogram' ? 'Odontograma' : 'Evolução'} criada em {formatDateTime(d.createdAt)}</small>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {data?.patients && (
            <section className="panel">
              <div className="panel-head"><h2>Indicadores</h2></div>
              <dl className="figures">
                <div><dt>Pacientes ativos</dt><dd>{data.patients.active}</dd></div>
                <div><dt>Novos em 30 dias</dt><dd>{data.patients.new30}</dd></div>
                <div><dt>Faltas em 30 dias</dt><dd>{data.agenda?.noShows30 ?? 0}</dd></div>
              </dl>
            </section>
          )}

          {nextDays.length > 0 && (
            <section className="panel">
              <div className="panel-head"><h2>Próximos dias</h2></div>
              <div className="mini-list">
                {nextDays.slice(0, 5).map((a) => (
                  <div key={a.id}>
                    <strong className="num">{formatDayLabel(a.startsAt)}, {formatTime(a.startsAt)}</strong> {a.patientSocialName || a.patientName || a.title}
                    <small>{a.title}{a.professionalName ? `, ${a.professionalName}` : ''}</small>
                  </div>
                ))}
              </div>
            </section>
          )}

          {data && data.support.open > 0 && (
            <section className="panel">
              <div className="panel-head"><h2>Suporte</h2><Link to="/suporte">Ver chamados</Link></div>
              <p className="panel-pad muted" style={{ fontSize: 13.5 }}>
                {data.support.open} {data.support.open === 1 ? 'chamado aberto' : 'chamados abertos'}
                {data.support.waiting > 0 && <>, {data.support.waiting} aguardando sua resposta</>}.
              </p>
            </section>
          )}

          {data?.activity && data.activity.length > 0 && (
            <section className="panel">
              <div className="panel-head"><h2>Atividade recente</h2></div>
              <div className="mini-list">
                {data.activity.map((e) => (
                  <div key={e.id}>
                    {ACTION_LABEL[e.action] ?? e.action}
                    {e.patientName && <> de {e.patientId ? <Link to={`/pacientes/${e.patientId}`}>{e.patientName}</Link> : e.patientName}</>}
                    <small>{e.userName ?? 'Sistema'}, {formatDateTime(e.createdAt)}</small>
                  </div>
                ))}
              </div>
              <div className="panel-foot"><Link to={`/workspace/clinicas/${me.current.clinicId}/auditoria`}>Ver auditoria completa</Link></div>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
