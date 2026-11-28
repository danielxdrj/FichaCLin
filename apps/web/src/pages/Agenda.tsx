import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError, patch, post } from '../lib/api';
import { CANCEL_REASON_LABEL } from '../lib/format';
import { useSession } from '../lib/session';
import { Icon } from '../components/Icon';
import { PatientPicker } from '../components/PatientPicker';
import {
  Button, ConfirmDialog, EmptyState, ErrorAlert, Field, Input, Modal, PageHead, Segmented, Select, Skeleton, Status, Textarea, useToast,
} from '../components/ui';

// Valores fixos definidos no backend (routes/agenda.ts e migração 005).
const KIND_LABEL: Record<string, string> = { consulta: 'Consulta', retorno: 'Retorno', compromisso: 'Compromisso', lembrete: 'Lembrete' };
const STATUS_LABEL: Record<string, string> = {
  agendado: 'Agendado', confirmado: 'Confirmado', concluido: 'Atendido', cancelado: 'Cancelado', faltou: 'Faltou',
};
const STATUS_TONE: Record<string, 'ok' | 'warn' | 'bad' | 'info' | 'off'> = {
  agendado: 'info', confirmado: 'ok', concluido: 'off', cancelado: 'bad', faltou: 'warn',
};

interface AgendaEvent {
  id: string; kind: string; title: string; startsAt: string; endsAt: string; status: string; notes: string | null;
  patientId: string | null; patientName: string | null; patientSocialName: string | null;
  professionalId: string | null; professionalName: string | null;
}
type View = 'dia' | 'semana';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const dayTitle = (d: Date) => {
  const t = d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
  return t.charAt(0).toUpperCase() + t.slice(1); // "Segunda-feira, 16 de novembro"
};
const toInputDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Agenda do consultório — compromissos planejados (consultas, retornos, compromissos, lembretes).
 * Não é a auditoria: o que aconteceu no sistema fica em Auditoria; aqui fica o que está marcado.
 */
type Mode = 'lista' | 'calendario';
const MODE_KEY = 'fichaclin-agenda-modo';
const HOUR_START = 7;
const HOUR_END = 21;
const HOUR_PX = 52;

/** Semana começando na segunda-feira. */
const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));

function readMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'calendario' ? 'calendario' : 'lista';
  } catch {
    return 'lista';
  }
}

export function AgendaPage() {
  const { can, writable: clinicWritable } = useSession();
  const [params, setParams] = useSearchParams();
  const [day, setDay] = useState(() => startOfDay(new Date()));
  const [mode, setModeState] = useState<Mode>(readMode);
  const [view, setView] = useState<View>('dia');
  const [professionalId, setProfessionalId] = useState('');
  const [professionals, setProfessionals] = useState<{ id: string; name: string }[]>([]);
  const [events, setEvents] = useState<AgendaEvent[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<{ event: AgendaEvent | null; start?: Date } | null>(null);
  const toast = useToast();
  const writable = can('patients:write') && clinicWritable;

  // Atalhos do painel inicial abrem direto o formulário de novo compromisso (?novo=1).
  useEffect(() => {
    if (params.get('novo') === '1') {
      if (writable) setEditing({ event: null });
      setParams({}, { replace: true });
    }
  }, [params, setParams, writable]);

  // Link direto para um compromisso (?data=AAAA-MM-DD&evento=id), usado pelo histórico das Automações.
  useEffect(() => {
    const d = params.get('data');
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
      const [y, m, dd] = d.split('-').map(Number);
      setDay(new Date(y, m - 1, dd));
    }
  }, [params]);
  useEffect(() => {
    const id = params.get('evento');
    if (!id || !events) return;
    const found = events.find((e) => e.id === id);
    if (found) {
      setEditing({ event: found });
      setParams({}, { replace: true });
    }
  }, [params, events, setParams]);

  function setMode(m: Mode) {
    setModeState(m);
    try { localStorage.setItem(MODE_KEY, m); } catch { /* preferência só nesta sessão */ }
  }

  // Lista: dia ou 7 dias a partir da data. Calendário: semana (seg–dom) que contém a data.
  const range = useMemo(() => {
    if (mode === 'calendario') { const w = startOfWeek(day); return { from: w, to: addDays(w, 7) }; }
    return { from: day, to: addDays(day, view === 'dia' ? 1 : 7) };
  }, [day, view, mode]);

  // Só a resposta do pedido mais recente vale (trocar de dia rápido não deixa uma semana antiga na tela).
  const latestLoad = useRef(0);
  const load = useCallback(async () => {
    setError(null);
    const seq = ++latestLoad.current;
    try {
      const q = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString() });
      if (professionalId) q.set('professionalId', professionalId);
      const r = await api<{ events: AgendaEvent[] }>(`/agenda?${q}`);
      if (seq === latestLoad.current) setEvents(r.events);
    } catch (err) {
      if (seq === latestLoad.current) setError(err);
    }
  }, [range, professionalId]);
  useEffect(() => { setEvents(null); load(); }, [load]);
  useEffect(() => { api('/agenda/professionals').then((r) => setProfessionals(r.professionals)).catch(() => {}); }, []);

  const step = mode === 'calendario' || view === 'semana' ? 7 : 1;
  const isToday = startOfDay(new Date()).getTime() === day.getTime();
  const openNew = (start?: Date) => { if (writable) setEditing({ event: null, start }); };

  return (
    <>
      <PageHead
        title="Agenda"
        subtitle="Consultas, retornos e compromissos do consultório."
        actions={writable && <Button variant="primary" icon="calendarPlus" onClick={() => openNew()}>Novo compromisso</Button>}
      />

      <div className="row wrap" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
        <div className="row wrap">
          <Segmented<Mode> label="Forma de visualização" value={mode} onChange={setMode} options={[['lista', 'Lista'], ['calendario', 'Calendário']]} />
          <div className="row" style={{ gap: 4 }}>
            <button className="btn btn-sm btn-ghost" aria-label={step === 1 ? 'Dia anterior' : 'Semana anterior'} onClick={() => setDay(addDays(day, -step))}><Icon name="chevronLeft" size={16} /></button>
            <button className="btn btn-sm" disabled={isToday} onClick={() => setDay(startOfDay(new Date()))}>Hoje</button>
            <button className="btn btn-sm btn-ghost" aria-label={step === 1 ? 'Próximo dia' : 'Próxima semana'} onClick={() => setDay(addDays(day, step))}><Icon name="chevronRight" size={16} /></button>
          </div>
          {mode === 'lista' ? (
            <>
              <input className="input" type="date" aria-label="Ir para a data" style={{ width: 160, height: 32 }} value={toInputDate(day)}
                onChange={(e) => { if (e.target.value) { const [y, m, d] = e.target.value.split('-').map(Number); setDay(new Date(y, m - 1, d)); } }} />
              <Segmented<View> label="Período" value={view} onChange={setView} options={[['dia', 'Dia'], ['semana', '7 dias']]} />
            </>
          ) : (
            <strong style={{ fontSize: 14 }}>{weekTitle(range.from)}</strong>
          )}
        </div>
        <div style={{ width: 220 }}>
          <Select aria-label="Filtrar por profissional" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}
            options={[['', 'Todos os profissionais'], ...professionals.map((p) => [p.id, p.name] as [string, string])]} />
        </div>
      </div>

      <ErrorAlert error={error} />
      {!events ? <Skeleton rows lines={5} /> : mode === 'lista' ? (
        <AgendaList events={events} days={view === 'dia' ? [day] : Array.from({ length: 7 }, (_, i) => addDays(day, i))}
          hint={view === 'dia' && writable} onOpen={(e) => setEditing({ event: e })} />
      ) : (
        <div className="cal-layout">
          <aside className="cal-side">
            <MiniMonth selected={day} weekStart={range.from} onPick={setDay} />
            <div className="cal-legend">
              {Object.entries(KIND_LABEL).map(([k, l]) => <span key={k}><i className={`cal-swatch kind-${k}`} />{l}</span>)}
            </div>
          </aside>
          <WeekGrid weekStart={range.from} events={events} writable={writable}
            onOpen={(e) => setEditing({ event: e })} onSlot={(d) => openNew(d)} />
        </div>
      )}

      {editing && (
        <EventModal event={editing.event} defaultStart={editing.start ?? new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0)}
          professionals={professionals} writable={writable}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => { setEditing(null); await load(); toast.show(msg); }} />
      )}
      {toast.node}
    </>
  );
}

const weekTitle = (from: Date) => {
  const to = addDays(from, 6);
  const f = (d: Date, withMonth: boolean) => d.toLocaleDateString('pt-BR', withMonth ? { day: '2-digit', month: 'short' } : { day: '2-digit' });
  return `${f(from, from.getMonth() !== to.getMonth())} – ${f(to, true)} de ${to.getFullYear()}`;
};

function AgendaList({ events, days, hint, onOpen }: { events: AgendaEvent[]; days: Date[]; hint: boolean; onOpen: (e: AgendaEvent) => void }) {
  return (
    <div className="stack" style={{ gap: 20 }}>
      {days.map((d) => {
        const list = events.filter((e) => startOfDay(new Date(e.startsAt)).getTime() === d.getTime());
        return (
          <div key={d.toISOString()}>
            <h2 style={{ fontSize: 14, marginBottom: 8 }}>{dayTitle(d)}</h2>
            <div className="panel agenda-day">
              {list.length === 0 ? (
                <EmptyState title="Nenhum compromisso">{hint ? 'Use "Novo compromisso" para agendar.' : undefined}</EmptyState>
              ) : list.map((e) => (
                <div key={e.id} className={`agenda-row ${e.status === 'cancelado' ? 'cancelled' : ''}`} role="button" tabIndex={0}
                  onClick={() => onOpen(e)} onKeyDown={(k) => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); onOpen(e); } }}
                  aria-label={`${hhmm(e.startsAt)} ${e.title}, ${STATUS_LABEL[e.status]}`}>
                  <div className="agenda-time">{hhmm(e.startsAt)}<small>até {hhmm(e.endsAt)}</small></div>
                  <div style={{ minWidth: 0 }}>
                    <div className="agenda-kind">{KIND_LABEL[e.kind]}</div>
                    <div className="agenda-title"><strong>{e.title}</strong></div>
                    <div className="subtle">
                      {[e.patientSocialName || e.patientName, e.professionalName].filter(Boolean).join(', ') || 'Sem paciente vinculado'}
                    </div>
                  </div>
                  <Status tone={STATUS_TONE[e.status]}>{STATUS_LABEL[e.status]}</Status>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Minicalendário do mês para saltar de semana. */
function MiniMonth({ selected, weekStart, onPick }: { selected: Date; weekStart: Date; onPick: (d: Date) => void }) {
  const [month, setMonth] = useState(() => new Date(selected.getFullYear(), selected.getMonth(), 1));
  useEffect(() => { setMonth(new Date(selected.getFullYear(), selected.getMonth(), 1)); }, [selected]);
  const first = startOfWeek(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const today = startOfDay(new Date()).getTime();
  const weekEnd = addDays(weekStart, 7).getTime();
  return (
    <div className="mini-month">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <button className="icon-btn mini-nav" aria-label="Mês anterior" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><Icon name="chevronLeft" size={14} /></button>
        <strong style={{ fontSize: 13 }}>{monthTitle(month)}</strong>
        <button className="icon-btn mini-nav" aria-label="Próximo mês" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><Icon name="chevronRight" size={14} /></button>
      </div>
      <div className="mini-grid" aria-label="Calendário do mês">
        {['S', 'T', 'Q', 'Q', 'S', 'S', 'D'].map((d, i) => <span key={i} className="mini-dow" aria-hidden="true">{d}</span>)}
        {cells.map((d) => {
          const t = d.getTime();
          const cls = [
            'mini-day',
            d.getMonth() !== month.getMonth() ? 'out' : '',
            t === today ? 'today' : '',
            t >= weekStart.getTime() && t < weekEnd ? 'in-week' : '',
          ].join(' ');
          return (
            <button key={t} className={cls} onClick={() => onPick(d)}
              aria-label={d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}>
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const monthTitle = (d: Date) => {
  const t = d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** Distribui compromissos sobrepostos lado a lado dentro do dia. */
function layoutDay(list: AgendaEvent[]) {
  const sorted = [...list].sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
  const placed: { e: AgendaEvent; lane: number; lanes: number }[] = [];
  let cluster: { e: AgendaEvent; lane: number; lanes: number }[] = [];
  let clusterEnd = 0;
  const flush = () => {
    const n = Math.max(...cluster.map((c) => c.lane)) + 1;
    cluster.forEach((c) => { c.lanes = n; });
    placed.push(...cluster);
    cluster = [];
  };
  for (const e of sorted) {
    const s = +new Date(e.startsAt);
    if (cluster.length && s >= clusterEnd) flush();
    const laneEnds: number[] = [];
    cluster.forEach((c) => { laneEnds[c.lane] = Math.max(laneEnds[c.lane] ?? 0, +new Date(c.e.endsAt)); });
    let lane = laneEnds.findIndex((end) => end <= s);
    if (lane < 0) lane = laneEnds.length;
    cluster.push({ e, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, +new Date(e.endsAt));
  }
  if (cluster.length) flush();
  return placed;
}

function WeekGrid({ weekStart, events, writable, onOpen, onSlot }: {
  weekStart: Date; events: AgendaEvent[]; writable: boolean; onOpen: (e: AgendaEvent) => void; onSlot: (d: Date) => void;
}) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const hours = Array.from({ length: HOUR_END - HOUR_START }, (_, i) => HOUR_START + i);
  const today = startOfDay(new Date()).getTime();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60000); return () => clearInterval(t); }, []);
  const minutesFromStart = (d: Date) => (d.getHours() - HOUR_START) * 60 + d.getMinutes();
  const outside = events.filter((e) => { const h = new Date(e.startsAt).getHours(); return h < HOUR_START || h >= HOUR_END; }).length;
  const gridVars = { '--hours': hours.length, '--hour-px': `${HOUR_PX}px` } as CSSProperties;

  return (
    <div className="panel cal-wrap">
      <div className="cal-scroll">
        <div className="cal-grid" style={gridVars}>
          <div className="cal-corner" />
          {days.map((d) => (
            <div key={+d} className={`cal-dayhead ${+d === today ? 'today' : ''}`}>
              <span>{d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')}</span>
              <strong>{d.getDate()}</strong>
            </div>
          ))}
          <div className="cal-hours">
            {hours.map((h) => <div key={h} className="cal-hour">{String(h).padStart(2, '0')}:00</div>)}
          </div>
          {days.map((d) => {
            const list = events.filter((e) => startOfDay(new Date(e.startsAt)).getTime() === +d);
            return (
              <div key={+d} className={`cal-col ${+d === today ? 'today' : ''} ${writable ? 'writable' : ''}`}
                onClick={(ev) => {
                  if (!writable || ev.target !== ev.currentTarget) return;
                  const mins = Math.max(0, Math.floor((ev.nativeEvent.offsetY / HOUR_PX) * 2) * 30); // blocos de 30 min
                  onSlot(new Date(d.getFullYear(), d.getMonth(), d.getDate(), HOUR_START, mins));
                }}
                title={writable ? 'Clique em um horário livre para agendar' : undefined}>
                {layoutDay(list).map(({ e, lane, lanes }) => {
                  const s = new Date(e.startsAt);
                  const end = new Date(e.endsAt);
                  const startMin = Math.max(0, minutesFromStart(s));
                  const endMin = Math.min(minutesFromStart(end), (HOUR_END - HOUR_START) * 60);
                  const top = (startMin / 60) * HOUR_PX;
                  const height = Math.max(22, ((endMin - startMin) / 60) * HOUR_PX - 2);
                  return (
                    <button key={e.id} className={`cal-event kind-${e.kind} ${e.status === 'cancelado' ? 'cancelled' : ''}`}
                      style={{ top, height, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }}
                      onClick={() => onOpen(e)}
                      aria-label={`${dayTitle(d)}, ${hhmm(e.startsAt)} a ${hhmm(e.endsAt)}: ${e.title}, ${STATUS_LABEL[e.status]}`}>
                      <span className="cal-event-time">{hhmm(e.startsAt)}</span>
                      <span className="cal-event-title">{e.title}</span>
                      {height > 44 && <span className="cal-event-meta">{e.patientSocialName || e.patientName || e.professionalName || KIND_LABEL[e.kind]}</span>}
                    </button>
                  );
                })}
                {+d === today && now.getHours() >= HOUR_START && now.getHours() < HOUR_END && (
                  <div className="cal-now" style={{ top: (minutesFromStart(now) / 60) * HOUR_PX }} aria-hidden="true" />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {outside > 0 && <p className="subtle panel-pad">{outside} compromisso(s) fora do horário exibido ({HOUR_START}h às {HOUR_END}h): veja na visualização em lista.</p>}
    </div>
  );
}

interface Conflict { id: string; scope: 'professional' | 'patient'; title: string; startsAt: string; endsAt: string; professionalName: string | null; patientName: string | null; patientSocialName: string | null }

const conflictText = (c: Conflict) => {
  const who = c.scope === 'professional' ? (c.professionalName ?? 'O profissional') : (c.patientSocialName || c.patientName || 'O paciente');
  return `${who} já tem "${c.title}" das ${hhmm(c.startsAt)} às ${hhmm(c.endsAt)}.`;
};

function EventModal({ event, defaultStart, professionals, writable, onClose, onSaved }: {
  event: AgendaEvent | null; defaultStart: Date; professionals: { id: string; name: string }[]; writable: boolean;
  onClose: () => void; onSaved: (msg: string) => void;
}) {
  const initialStart = event ? new Date(event.startsAt) : defaultStart;
  const initialEnd = event ? new Date(event.endsAt) : new Date(initialStart.getTime() + 30 * 60000);
  const time = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const [form, setForm] = useState({
    kind: event?.kind ?? 'consulta', title: event?.title ?? '', date: toInputDate(initialStart),
    start: time(initialStart), end: time(initialEnd), professionalId: event?.professionalId ?? '', notes: event?.notes ?? '',
  });
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(
    event?.patientId ? { id: event.patientId, name: event.patientSocialName || event.patientName || 'Paciente' } : null,
  );
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const locked = !writable || event?.status === 'cancelado';

  const minutes = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const toTime = (mins: number) => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  /** Ao mudar o início, o término acompanha (mantém a duração). */
  function setStart(v: string) {
    if (!v) return set('start', v);
    const duration = Math.max(15, minutes(form.end) - minutes(form.start));
    setForm((f) => ({ ...f, start: v, end: toTime(Math.min(minutes(v) + duration, 23 * 60 + 59)) }));
  }

  function payload() {
    const [y, m, d] = form.date.split('-').map(Number);
    const at = (t: string) => { const [h, mi] = t.split(':').map(Number); return new Date(y, m - 1, d, h, mi).toISOString(); };
    return {
      kind: form.kind, title: form.title, startsAt: at(form.start), endsAt: at(form.end),
      patientId: patient?.id ?? null, professionalId: form.professionalId || null, notes: form.notes || null,
    };
  }
  const endBeforeStart = Boolean(form.start && form.end) && minutes(form.end) <= minutes(form.start);

  // Checagem prévia de conflito (o banco também barra, inclusive em gravações simultâneas).
  useEffect(() => {
    if (locked || form.kind === 'lembrete' || !form.date || !form.start || !form.end || endBeforeStart || (!patient && !form.professionalId)) {
      setConflicts([]);
      return;
    }
    const t = setTimeout(() => {
      const p = payload();
      const q = new URLSearchParams({ startsAt: p.startsAt, endsAt: p.endsAt, kind: p.kind });
      if (p.professionalId) q.set('professionalId', p.professionalId);
      if (p.patientId) q.set('patientId', p.patientId);
      if (event) q.set('excludeId', event.id);
      api<{ conflicts: Conflict[] }>(`/agenda/conflicts?${q}`).then((r) => setConflicts(r.conflicts)).catch(() => setConflicts([]));
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.kind, form.date, form.start, form.end, form.professionalId, patient?.id, locked, endBeforeStart]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (endBeforeStart) return setError(new Error('O término precisa ser depois do início.'));
    setBusy('save');
    try {
      if (event) await patch(`/agenda/${event.id}`, { event: payload() });
      else await post('/agenda', payload());
      onSaved(event ? 'Compromisso atualizado' : 'Compromisso agendado');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'AGENDA_CONFLICT') {
        const c = (err.details as { conflict?: Conflict; scope?: Conflict['scope'] } | undefined);
        if (c?.conflict) setConflicts([{ ...c.conflict, scope: c.scope ?? 'professional' }]);
      }
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  async function setStatus(status: string, msg: string, reason?: { code: string; text?: string }) {
    setError(null);
    setBusy(status);
    try {
      await patch(`/agenda/${event!.id}`, reason ? { status, reason } : { status });
      onSaved(msg);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  const attendable = Boolean(event?.patientId) && (event?.kind === 'consulta' || event?.kind === 'retorno');

  return (
    <Modal title={event ? (locked ? 'Compromisso' : 'Editar compromisso') : 'Novo compromisso'} onClose={onClose} closeOnBackdrop={false}>
      <form className="stack" onSubmit={submit}>
        <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
          <div className="form-grid">
            <Field className="col-4" label="Tipo">
              <Select value={form.kind} onChange={(e) => set('kind', e.target.value)} options={Object.entries(KIND_LABEL)} />
            </Field>
            <Field className="col-8" label="Título"><Input value={form.title} maxLength={120} onChange={(e) => set('title', e.target.value)} placeholder="Ex.: Avaliação inicial" required /></Field>
            <Field className="col-4" label="Data"><Input type="date" value={form.date} onChange={(e) => set('date', e.target.value)} required /></Field>
            <Field className="col-4" label="Início"><Input type="time" value={form.start} step={300} onChange={(e) => setStart(e.target.value)} required /></Field>
            <Field className="col-4" label="Término" error={endBeforeStart ? 'Depois do início' : null}>
              <Input type="time" value={form.end} step={300} onChange={(e) => set('end', e.target.value)} required />
            </Field>
            <Field className="col-6" label="Paciente" hint={form.kind === 'compromisso' || form.kind === 'lembrete' ? 'Opcional' : undefined}>
              <PatientPicker label="Paciente" value={patient} onChange={setPatient} disabled={locked} />
            </Field>
            <Field className="col-6" label="Profissional">
              <Select value={form.professionalId} onChange={(e) => set('professionalId', e.target.value)}
                options={[['', 'Nenhum'], ...professionals.map((p) => [p.id, p.name] as [string, string])]} />
            </Field>
          </div>
          {conflicts.length > 0 && (
            <div className="alert warning" role="alert">
              <Icon name="alert" size={16} />
              <div>
                <strong>Horário ocupado</strong>
                {conflicts.map((c) => <div key={c.id + c.scope} className="conflict">{conflictText(c)}</div>)}
                <div className="subtle" style={{ marginTop: 4 }}>Escolha outro horário ou outro profissional. Profissionais diferentes podem atender no mesmo horário.</div>
              </div>
            </div>
          )}
          <Field label="Observação administrativa" hint="Não registre informação clínica aqui: ela pertence ao prontuário do paciente.">
            <Textarea value={form.notes} maxLength={500} onChange={(e) => set('notes', e.target.value)} style={{ minHeight: 64 }} />
          </Field>
        </fieldset>
        {event?.patientId && <Link to={`/pacientes/${event.patientId}`}>Abrir ficha do paciente</Link>}
        <ErrorAlert error={conflicts.length && error instanceof ApiError && error.code === 'AGENDA_CONFLICT' ? null : error} />
        {event && writable && event.status !== 'cancelado' && (
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="subtle">Situação atual: {STATUS_LABEL[event.status]}.</span>
            <span className="spacer" />
            {event.status !== 'confirmado' && event.status !== 'concluido' && (
              <Button size="sm" busy={busy === 'confirmado'} onClick={() => setStatus('confirmado', 'Compromisso confirmado')} type="button">Confirmar</Button>
            )}
            {attendable && event.status !== 'concluido' && (
              <Button size="sm" busy={busy === 'concluido'} onClick={() => setStatus('concluido', 'Atendimento registrado')} type="button">Atendido</Button>
            )}
            {attendable && event.status !== 'faltou' && (
              <Button size="sm" busy={busy === 'faltou'} onClick={() => setStatus('faltou', 'Falta registrada')} type="button">Faltou</Button>
            )}
            <Button size="sm" variant="danger" onClick={() => setCancelling(true)} type="button">Cancelar compromisso</Button>
          </div>
        )}
        {event?.status === 'cancelado' && <p className="subtle">Compromisso cancelado. O registro continua no histórico da agenda.</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>{locked ? 'Fechar' : 'Descartar'}</button>
          {!locked && (
            <Button type="submit" variant="primary" busy={busy === 'save'} busyLabel="Salvando…" disabled={endBeforeStart}>
              {event ? 'Salvar alterações' : 'Agendar'}
            </Button>
          )}
        </div>
      </form>
      {cancelling && (
        <CancelDialog onCancel={() => setCancelling(false)}
          onConfirm={(reason) => { setCancelling(false); setStatus('cancelado', 'Compromisso cancelado', reason); }} />
      )}
    </Modal>
  );
}

/**
 * Cancelamento com justificativa OPCIONAL (vai para a Auditoria; sem escolha, fica "sem justificativa").
 * "Outro" abre um campo de texto livre.
 */
function CancelDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: (reason?: { code: string; text?: string }) => void }) {
  const [code, setCode] = useState('');
  const [text, setText] = useState('');
  return (
    <Modal title="Cancelar compromisso" onClose={onCancel} footer={<>
      <button type="button" className="btn" data-close data-autofocus onClick={onCancel}>Voltar</button>
      <Button variant="danger" onClick={() => onConfirm(code ? { code, text: code === 'outro' && text.trim() ? text.trim() : undefined } : undefined)}>
        Cancelar compromisso
      </Button>
    </>}>
      <div className="stack" style={{ gap: 14 }}>
        <p className="muted">O compromisso fica marcado como cancelado, libera o horário e continua visível no histórico da agenda.</p>
        <Field label="Justificativa (opcional)" hint="Aparece na Auditoria. Sem escolha, fica registrado como sem justificativa.">
          <Select value={code} onChange={(e) => setCode(e.target.value)}
            options={[['', 'Sem justificativa'], ...Object.entries(CANCEL_REASON_LABEL)]} />
        </Field>
        {code === 'outro' && (
          <Field label="Descreva o motivo" hint="Não registre informação clínica aqui.">
            <Textarea value={text} maxLength={300} onChange={(e) => setText(e.target.value)} style={{ minHeight: 64 }} autoFocus />
          </Field>
        )}
      </div>
    </Modal>
  );
}
