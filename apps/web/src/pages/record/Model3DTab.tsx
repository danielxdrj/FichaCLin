import { lazy, Suspense, useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { api, post } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useSession } from '../../lib/session';
import {
  READING_KIND, READING_QUALITY, applyFindings, canApply, confidenceLabel, describeFinding, type Reading,
} from '../../lib/radiograph-reading';
import { Button, ConfirmDialog, ErrorAlert, Field, Loading, Segmented, Status, useToast } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { useAttachmentImage } from '../../components/XrayGallery';
import {
  FACE_LABEL, STATUS, faceWithDepth, hasMarks, isDefaultTooth, marksText, normalizeTooth, positionText, type Face, type ToothMarks, type ToothState,
} from '../../components/Tooth';
import { ToothStateEditor } from '../../components/ToothEditor';
import type { ArchView, Cut, Layer, Pen } from '../../components/Model3DViewer';
import type { Patient } from '../PatientRecord';

// three.js só é baixado quando esta aba é aberta.
const Model3DViewer = lazy(() => import('../../components/Model3DViewer'));

/** Mesma ordem do odontograma (FDI): superior e inferior, da direita para a esquerda do paciente. */
const ARCHES: [string, number[]][] = [
  ['Arcada superior', [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28]],
  ['Arcada inferior', [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38]],
];

const LAYER_HINT: Record<Layer, string> = {
  gengiva: '',
  osso: ' Sem a gengiva aparece o osso alveolar: a crista fica um pouco abaixo do colo de cada dente.',
  raizes: ' Com o osso transparente, as raízes aparecem inteiras.',
};

/** Faces que cada corte mostra por dentro. */
const CUT_FACES: Record<Exclude<Cut, 'inteiro'>, Face[]> = { vl: ['V', 'L', 'O'], md: ['M', 'D', 'O'] };

/** Espessura do traço da caneta, no tamanho do modelo (1 ≈ 10 mm). */
type Brush = 'fina' | 'media' | 'grossa';
const BRUSH: Record<Brush, number> = { fina: 0.04, media: 0.07, grossa: 0.12 };

interface Chart { teeth: Record<string, ToothState>; procedures: unknown[] }

/**
 * Tela cheia de verdade quando o navegador permite; onde não permite (Safari do iPhone, por exemplo), o painel
 * ocupa a janela inteira e Esc fecha.
 */
function useFullscreen(ref: RefObject<HTMLElement>) {
  const [native, setNative] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const onChange = () => setNative(Boolean(ref.current) && document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [ref]);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setExpanded(false); };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; };
  }, [expanded]);
  async function toggle() {
    if (native) { await document.exitFullscreen().catch(() => undefined); return; }
    if (expanded) { setExpanded(false); return; }
    const el = ref.current;
    if (el && document.fullscreenEnabled && typeof el.requestFullscreen === 'function') {
      try { await el.requestFullscreen(); return; } catch { /* segue para o painel expandido */ }
    }
    setExpanded(true);
  }
  return { on: native || expanded, native, expanded, toggle };
}

/** A radiografia lida, com a região do achado em foco destacada. */
function ReadingImage({ patientId, attachmentId, box }: { patientId: string; attachmentId: string; box: number[] | null }) {
  const url = useAttachmentImage(patientId, attachmentId);
  return (
    <div className="reading-image">
      {url ? <img src={url} alt="Radiografia lida pela IA" /> : <span className="spinner" aria-hidden="true" />}
      {url && box && box.length === 4 && (
        <span className="reading-box" aria-hidden="true"
          style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%` }} />
      )}
    </div>
  );
}

/**
 * Modelo 3D. Por enquanto mostra uma arcada GENÉRICA de demonstração (não é exame do paciente), com a situação do
 * odontograma assinado em cada dente — cárie e restauração só nas faces marcadas, dentes inclusos e inclinados na
 * posição registrada. Camadas gengiva → osso → raízes, dente isolado (inteiro ou cortado ao meio) e tela cheia.
 * No dente isolado dá para editar situação, faces, profundidade da cárie e posição. "Atualizar modelo" lê a
 * radiografia mais recente com IA (plano Master, servidor com a leitura ligada): as sugestões aparecem para revisão
 * e só entram no prontuário quando o dentista aplica e assina uma nova versão do odontograma.
 */
export function Model3DTab({ patient, readOnly }: { patient: Patient; readOnly: boolean }) {
  const { can } = useSession();
  const toast = useToast();
  const editable = can('clinical:write') && !readOnly && patient.active;
  const [chart, setChart] = useState<Chart | null>(null);
  const [draft, setDraft] = useState<Record<string, ToothState> | null>(null); // alterações ainda não assinadas
  const [view, setView] = useState<ArchView>('ambas');
  const [layer, setLayer] = useState<Layer>('gengiva');
  const [selected, setSelected] = useState<string | null>(null);
  const [isolated, setIsolated] = useState(false);
  const [cut, setCut] = useState<Cut>('inteiro');
  const [editing, setEditing] = useState(false);
  const [pen, setPen] = useState<Pen>('off');
  const [brush, setBrush] = useState<Brush>('media');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  // Leitura de radiografia por IA.
  const [aiReady, setAiReady] = useState(false);
  const [readings, setReadings] = useState<Reading[]>([]);
  const [chosen, setChosen] = useState<{ id: string; set: Set<number> } | null>(null);
  const [focusIdx, setFocusIdx] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const [aiError, setAiError] = useState<unknown>(null);
  const shell = useRef<HTMLDivElement>(null);
  const full = useFullscreen(shell);
  const webgl = (() => {
    try { return Boolean(document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl')); } catch { return false; }
  })();

  const load = useCallback(async () => {
    try {
      const r = await api(`/patients/${patient.id}/odontogram`);
      setChart({ teeth: r.entry?.content?.teeth ?? {}, procedures: r.entry?.content?.procedures ?? [] });
    } catch (e) {
      setError(e);
      setChart({ teeth: {}, procedures: [] });
    }
  }, [patient.id]);
  useEffect(() => { load(); }, [load]);

  const loadReadings = useCallback(async () => {
    if (!editable) return;
    try {
      setReadings((await api<{ readings: Reading[] }>(`/patients/${patient.id}/readings`)).readings);
    } catch { /* sem leituras para mostrar */ }
  }, [editable, patient.id]);
  useEffect(() => { loadReadings(); }, [loadReadings]);
  useEffect(() => {
    if (!editable) return;
    api<{ available: boolean }>('/readings/status').then((s) => setAiReady(s.available)).catch(() => setAiReady(false));
  }, [editable]);

  useEffect(() => {
    if (!draft) return;
    const onBefore = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [draft]);

  // Leitura pendente mais recente: as sugestões confiáveis já vêm marcadas e o modelo mostra o resultado.
  const pending = readings.find((r) => r.status === 'pendente') ?? null;
  function choose(set: Set<number>) {
    if (!pending || !chart) return;
    setChosen({ id: pending.id, set });
    setDraft(applyFindings(chart.teeth, pending.findings.dentes.filter((_, i) => set.has(i))));
  }
  useEffect(() => {
    if (!pending || !chart || chosen?.id === pending.id) return;
    const initial = new Set(pending.findings.dentes.flatMap((f, i) => (canApply(f) && f.confianca >= 0.6 ? [i] : [])));
    choose(initial);
    const first = pending.findings.dentes.findIndex((f) => f.regiao.length === 4);
    setFocusIdx(first >= 0 ? first : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.id, chart]);

  const teeth = draft ?? chart?.teeth ?? null;
  const state = selected && teeth ? teeth[selected] ?? { status: 'higido', faces: [] } : null;
  const byFace = state ? STATUS[state.status]?.byFace : false;
  const absent = state?.status === 'ausente';
  const isolate = isolated && selected && !absent ? selected : null;
  const hiddenCaries = isolate && cut !== 'inteiro' && state?.status === 'carie'
    ? state.faces.filter((f) => !CUT_FACES[cut].includes(f)) : [];
  const reviewing = Boolean(pending && chosen?.id === pending.id);

  function leaveIsolation() {
    setIsolated(false);
    setCut('inteiro');
    setEditing(false);
    setPen('off');
  }

  /** Escolher outro dente (no modelo ou na lista). Isolado, passa a isolar o novo; dente ausente volta à arcada. */
  function pick(n: string | null) {
    setSelected(n);
    if (!n || teeth?.[n]?.status === 'ausente') leaveIsolation();
  }

  /** Altera o dente selecionado no rascunho; o modelo mostra na hora. */
  function updateTooth(t: ToothState) {
    if (!selected || !chart) return;
    const next = { ...(draft ?? chart.teeth) };
    const tooth = normalizeTooth(t);
    if (isDefaultTooth(tooth)) delete next[selected];
    else next[selected] = tooth;
    setDraft(next);
  }

  /** Marcação pintada com a caneta (ou apagada com a borracha) num dente: entra no rascunho do odontograma. */
  function updateMarks(tooth: string, marks: ToothMarks) {
    if (!chart) return;
    const next = { ...(draft ?? chart.teeth) };
    const t = normalizeTooth({ ...(next[tooth] ?? { status: 'higido', faces: [] }), marks });
    if (isDefaultTooth(t)) delete next[tooth];
    else next[tooth] = t;
    setDraft(next);
  }

  /** Clique numa face do dente isolado: marca ou desmarca; num dente hígido, marca cárie nessa face. */
  function toggleFace(f: Face) {
    if (!state) return;
    if (STATUS[state.status]?.byFace) {
      updateTooth({ ...state, faces: state.faces.includes(f) ? state.faces.filter((x) => x !== f) : [...state.faces, f] });
    } else if (state.status === 'higido') {
      updateTooth({ ...state, status: 'carie', faces: [f] });
    }
  }

  function discardDraft() {
    setDraft(null);
    if (chosen) setChosen({ id: chosen.id, set: new Set() });
  }

  /** "Atualizar modelo": lê com IA a radiografia mais recente da ficha e mostra as sugestões para revisão. */
  async function updateModel() {
    setAiError(null);
    setReading(true);
    try {
      const latest = (await api<{ attachments: { id: string }[] }>(`/patients/${patient.id}/attachments`)).attachments[0];
      if (!latest) throw new Error('Anexe uma radiografia na aba Odontograma para atualizar o modelo.');
      const previous = pending;
      await post<Reading>(`/patients/${patient.id}/attachments/${latest.id}/readings`);
      // A leitura nova substitui a pendente anterior, que fica registrada como descartada.
      if (previous) await post(`/readings/${previous.id}/review`, { status: 'descartada' }).catch(() => undefined);
      setChosen(null);
      leaveIsolation();
      await loadReadings();
      toast.show('Leitura pronta: confira as sugestões ao lado');
    } catch (err) {
      setAiError(err);
    } finally {
      setReading(false);
    }
  }

  async function discardReading() {
    if (!pending) return;
    setAiError(null);
    try {
      await post(`/readings/${pending.id}/review`, { status: 'descartada' });
      setDraft(null);
      setChosen(null);
      await loadReadings();
      toast.show('Leitura descartada');
    } catch (err) {
      setAiError(err);
    }
  }

  function focusFinding(i: number) {
    if (!pending) return;
    setFocusIdx(i);
    pick(pending.findings.dentes[i].dente);
  }

  async function askSave() {
    // O diálogo abre por cima da página: sai da tela cheia nativa para ele aparecer.
    if (full.native) await document.exitFullscreen().catch(() => undefined);
    setSaveError(null);
    setConfirm(true);
  }

  async function signSave() {
    if (!chart || !draft) return;
    setBusy(true);
    try {
      const entry = await post<{ id: string }>(`/patients/${patient.id}/entries`, { kind: 'odontogram', content: { teeth: draft, procedures: chart.procedures }, sign: true });
      // As sugestões revisadas entram nesta versão: a leitura fica marcada como aplicada (rastreio).
      if (pending && chosen?.id === pending.id && chosen.set.size) {
        await post(`/readings/${pending.id}/review`, { status: 'aplicada', entryId: entry.id });
      }
      setConfirm(false);
      setDraft(null);
      setChosen(null);
      setEditing(false);
      toast.show('Odontograma salvo e assinado');
      await Promise.all([load(), loadReadings()]);
    } catch (err) {
      setSaveError(err);
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  }

  const stageHint = reading
    ? 'Lendo a radiografia mais recente com IA. Isso pode levar até um minuto.'
    : isolate && pen === 'pintar'
      ? `Caneta: arraste sobre o dente${cut !== 'inteiro' ? ' ou sobre o corte' : ''} para marcar onde há cárie. O botão direito (ou dois dedos) gira; a roda aproxima.`
      : isolate && pen === 'apagar'
        ? 'Borracha: arraste sobre a marcação para apagar. O botão direito (ou dois dedos) gira; a roda aproxima.'
        : editing && isolate
      ? 'Clique nas faces do dente para marcar ou desmarcar (num dente hígido, marca cárie). Arraste para girar.'
      : isolate && cut !== 'inteiro'
        ? `Dente ${isolate} cortado ao meio, ${cut === 'vl' ? 'visto pela mesial (corte vestibulolingual)' : 'visto pela vestibular (corte mesiodistal)'}. Arraste para girar e use a roda do mouse (ou dois dedos) para aproximar.`
        : isolate
          ? `Só o dente ${isolate}, com coroa e raízes, visto pela face vestibular. Arraste para girar e use a roda do mouse (ou dois dedos) para aproximar.`
          : `Arraste para girar, use a roda do mouse (ou dois dedos) para aproximar e clique num dente para ver a situação.${LAYER_HINT[layer]}`;

  const focused = pending && focusIdx !== null ? pending.findings.dentes[focusIdx] ?? null : null;

  return (
    <div className="stack">
      <div className="alert info" role="note">
        <span>
          <strong>Modelo de demonstração.</strong> Arcada genérica gerada pelo sistema, não é um exame deste paciente.
          A situação e a posição de cada dente vêm do odontograma assinado. O envio de arquivos de scanner intraoral virá numa próxima etapa.
        </span>
      </div>
      <ErrorAlert error={error} />
      <div ref={shell} className={`model3d-layout${full.expanded ? ' is-expanded' : ''}`}>
        <section className="model3d-panel" aria-label="Visualização 3D da arcada">
          <div className="model3d-toolbar">
            {isolate ? (
              <>
                <button type="button" className="btn btn-sm" onClick={leaveIsolation}>
                  <Icon name="arrowLeft" size={16} /> Voltar à arcada
                </button>
                <span className="model3d-iso">Dente {isolate}</span>
                <Segmented label="Corte do dente" value={cut} onChange={setCut}
                  options={[['inteiro', 'Inteiro'], ['vl', 'Corte V-L'], ['md', 'Corte M-D']]} />
                {editable && (
                  <div className="pen-tools" role="group" aria-label="Marcar cárie à mão">
                    <button type="button" className={`btn btn-sm${pen === 'pintar' ? ' btn-primary' : ''}`} aria-pressed={pen === 'pintar'}
                      onClick={() => setPen(pen === 'pintar' ? 'off' : 'pintar')}>
                      <Icon name="brush" size={16} /> Caneta
                    </button>
                    <button type="button" className={`btn btn-sm${pen === 'apagar' ? ' btn-primary' : ''}`} aria-pressed={pen === 'apagar'}
                      onClick={() => setPen(pen === 'apagar' ? 'off' : 'apagar')}>
                      <Icon name="eraser" size={16} /> Borracha
                    </button>
                    {pen !== 'off' && (
                      <Segmented label="Espessura do traço" value={brush} onChange={setBrush}
                        options={[['fina', 'Fina'], ['media', 'Média'], ['grossa', 'Grossa']]} />
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <Segmented label="Arcadas" value={view} onChange={setView}
                  options={[['ambas', 'Ambas'], ['superior', 'Superior'], ['inferior', 'Inferior']]} />
                <Segmented label="Camadas" value={layer} onChange={setLayer}
                  options={[['gengiva', 'Gengiva'], ['osso', 'Osso'], ['raizes', 'Raízes']]} />
              </>
            )}
            <span className="spacer" />
            {editable && aiReady && !isolate && (
              <Button size="sm" icon="refresh" busy={reading} busyLabel="Lendo a radiografia…" onClick={updateModel}>Atualizar modelo</Button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setResetKey((k) => k + 1)}>Restaurar vista</button>
            <button type="button" className="btn btn-sm" onClick={full.toggle}>
              <Icon name={full.on ? 'minimize' : 'maximize'} size={16} /> {full.on ? 'Sair da tela cheia' : 'Tela cheia'}
            </button>
          </div>
          {!webgl ? (
            <p className="muted" style={{ padding: 24 }}>Este navegador não tem suporte a gráficos 3D (WebGL).</p>
          ) : !teeth ? <Loading /> : (
            <Suspense fallback={<Loading label="Carregando o visualizador…" />}>
              <Model3DViewer teeth={teeth} view={view} layer={layer} isolate={isolate} cut={isolate ? cut : 'inteiro'}
                editing={editing && Boolean(isolate) && pen === 'off'} onFace={toggleFace}
                pen={isolate && editable ? pen : 'off'} brush={BRUSH[brush]} onMarks={updateMarks}
                selected={selected} onSelect={pick} resetKey={resetKey} />
            </Suspense>
          )}
          <p className="subtle model3d-hint">{stageHint}</p>
        </section>

        <aside className="model3d-side">
          <ErrorAlert error={aiError} />
          {reviewing && pending && chosen && !editing && (
            <section className="reading-review" aria-label="Sugestões da leitura por IA">
              <h2>Sugestões da leitura por IA</h2>
              <p className="subtle">
                {READING_KIND[pending.findings.tipo]}, qualidade {READING_QUALITY[pending.findings.qualidade]}. Lida em {formatDateTime(pending.createdAt)} ({pending.model}).
                É uma sugestão: confira cada item na radiografia antes de aplicar.
              </p>
              <ReadingImage patientId={patient.id} attachmentId={pending.attachmentId} box={focused?.regiao ?? null} />
              {pending.findings.resumo && <p className="reading-summary">{pending.findings.resumo}</p>}
              {pending.findings.divergencias.length > 0 && (
                <div className="alert warning" role="note">
                  <div className="stack" style={{ gap: 4 }}>
                    <strong>Não confere com o odontograma</strong>
                    {pending.findings.divergencias.map((d, i) => <span key={i}>{d}</span>)}
                  </div>
                </div>
              )}
              {pending.findings.dentes.length === 0 ? (
                <p className="muted">A leitura não encontrou nada a registrar.</p>
              ) : (
                <ul className="reading-list">
                  {pending.findings.dentes.map((f, i) => {
                    const conf = confidenceLabel(f.confianca);
                    return (
                      <li key={`${f.dente}-${i}`} className={`reading-item${focusIdx === i ? ' is-focus' : ''}`}>
                        <input id={`achado-${i}`} type="checkbox" checked={chosen.set.has(i)} disabled={!canApply(f)}
                          onChange={(e) => {
                            const set = new Set(chosen.set);
                            if (e.target.checked) set.add(i); else set.delete(i);
                            choose(set);
                          }} />
                        <label htmlFor={`achado-${i}`}>
                          <span><strong>Dente {f.dente}</strong> {describeFinding(f)}</span>
                          <Status tone={conf.tone}>{conf.text}</Status>
                          {f.observacao && <small className="subtle">{f.observacao}</small>}
                          {!canApply(f) && <small className="subtle">O odontograma ainda não registra implante.</small>}
                        </label>
                        <button type="button" className="icon-btn" aria-label={`Ver o dente ${f.dente}`} title="Ver no modelo e na radiografia" onClick={() => focusFinding(i)}>
                          <Icon name="focus" size={16} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {pending.findings.limitacoes.length > 0 && (
                <ul className="model3d-notes">{pending.findings.limitacoes.map((l, i) => <li key={i}>{l}</li>)}</ul>
              )}
              <p className="subtle">Dentes inclusos ficam sob a gengiva: use a camada Osso ou Raízes para vê-los. Para um ajuste fino, isole o dente e use Editar dente.</p>
              <div className="model3d-actions">
                <Button variant="primary" size="sm" disabled={!chosen.set.size || !draft} onClick={askSave}>Aplicar e assinar</Button>
                <button type="button" className="btn btn-sm" onClick={discardReading}>Descartar leitura</button>
              </div>
            </section>
          )}

          <h2>{selected ? `Dente ${selected}` : 'Selecione um dente'}</h2>
          <Field label="Escolher dente">
            <select className="select" value={selected ?? ''} onChange={(e) => pick(e.target.value || null)}>
              <option value="">Clique no modelo ou escolha aqui</option>
              {ARCHES.map(([label, list]) => (
                <optgroup key={label} label={label}>
                  {list.map((n) => {
                    const st = teeth?.[String(n)];
                    const extra = st && st.status !== 'higido' ? ` (${(STATUS[st.status]?.label ?? st.status).toLowerCase()})` : '';
                    return <option key={n} value={String(n)}>{`${n}${extra}`}</option>;
                  })}
                </optgroup>
              ))}
            </select>
          </Field>

          {editing && isolate && state ? (
            <div className="model3d-edit">
              <ToothStateEditor value={state} onChange={updateTooth} />
              {!byFace && state.status !== 'higido' && (
                <p className="subtle">Para marcar faces no dente, escolha Cárie ou Restauração.</p>
              )}
              <div className="model3d-actions">
                <Button variant="primary" size="sm" disabled={!draft} onClick={askSave}>Salvar e assinar</Button>
                <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>Fechar edição</button>
              </div>
            </div>
          ) : (
            <div className="model3d-info" aria-live="polite">
              {!selected || !state ? (
                <p className="muted">Clique num dente do modelo ou escolha na lista para ver a situação registrada no odontograma.</p>
              ) : (
                <dl className="kv">
                  <dt>Situação</dt>
                  <dd><span className="model3d-swatch" style={{ background: STATUS[state.status]?.color }} aria-hidden="true" />{STATUS[state.status]?.label ?? state.status}</dd>
                  {byFace && (
                    <><dt>Faces</dt><dd>{state.faces.length ? state.faces.map((f) => faceWithDepth(state, f)).join(', ') : 'não informadas no odontograma'}</dd></>
                  )}
                  {positionText(state) && <><dt>Posição</dt><dd>{positionText(state)}</dd></>}
                  {hasMarks(state) && <><dt>Marcação</dt><dd>{marksText(state)}</dd></>}
                  {state.note && <><dt>Observação</dt><dd>{state.note}</dd></>}
                </dl>
              )}
              {isolate && editable && state && hasMarks(state) && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => updateMarks(isolate, {})}>
                  <Icon name="eraser" size={16} /> Limpar a marcação deste dente
                </button>
              )}
            </div>
          )}

          {selected && !editing && (
            <div className="model3d-actions">
              {isolate ? (
                <button type="button" className="btn btn-sm" onClick={leaveIsolation}>
                  <Icon name="arrowLeft" size={16} /> Voltar à arcada
                </button>
              ) : (
                <button type="button" className="btn btn-sm" disabled={absent} onClick={() => setIsolated(true)}>
                  <Icon name="focus" size={16} /> Isolar dente
                </button>
              )}
              {isolate && editable && (
                <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
                  <Icon name="edit" size={16} /> Editar dente
                </button>
              )}
            </div>
          )}
          {absent && <p className="subtle model3d-absent">Dente ausente: não há o que isolar.</p>}

          {draft && !editing && !reviewing && (
            <div className="alert warning model3d-pending" role="status">
              <span>
                Há alterações no odontograma ainda não assinadas.
                <span className="model3d-actions">
                  <Button variant="primary" size="sm" onClick={askSave}>Salvar e assinar</Button>
                  <button type="button" className="btn btn-sm" onClick={discardDraft}>Descartar alterações</button>
                </span>
              </span>
            </div>
          )}
          <ErrorAlert error={saveError} />

          {isolate && cut !== 'inteiro' && (
            <>
              <div className="legend" style={{ marginTop: 16 }}>
                <span><i style={{ background: 'var(--model-tooth)' }} />Esmalte</span>
                <span><i style={{ background: 'var(--model-dentin)' }} />Dentina</span>
                {state?.status === 'tratamento_canal'
                  ? <span><i style={{ background: 'var(--odonto-canal)' }} />Canal tratado</span>
                  : <span><i style={{ background: 'var(--model-pulp)' }} />Polpa</span>}
                <span><i style={{ background: 'var(--odonto-carie)' }} />Cárie</span>
                <span><i style={{ background: 'var(--model-lesion)' }} />Lesão no ápice</span>
              </div>
              {hiddenCaries.length > 0 && (
                <p className="subtle model3d-absent">
                  A cárie na face {hiddenCaries.map((f) => FACE_LABEL[f]).join(' e ')} aparece no corte {cut === 'vl' ? 'M-D' : 'V-L'}.
                </p>
              )}
            </>
          )}
          {!(isolate && cut !== 'inteiro') && (
            <div className="legend" style={{ marginTop: 16 }}>
              {Object.entries(STATUS).filter(([k]) => k !== 'ausente').map(([k, s]) => (
                <span key={k}><i style={{ background: k === 'higido' ? 'var(--model-tooth)' : s.color }} />{s.label}</span>
              ))}
              <span><i style={{ background: 'var(--model-lesion)' }} />Lesão no ápice</span>
            </div>
          )}
          <ul className="model3d-notes">
            <li>Cárie e restauração aparecem só nas faces marcadas: mesial voltada para o meio da boca, distal para trás, vestibular para fora, lingual/palatina para dentro e oclusal/incisal em cima.</li>
            <li>Dente semi-incluso ou incluso aparece afundado no osso e inclinado como registrado; a gengiva cobre a coroa.</li>
            <li>Isolar dente mostra só o dente. O corte V-L (vestibulolingual) ou M-D (mesiodistal) abre o dente ao meio: esmalte, dentina, polpa e até onde a cárie chegou.</li>
            {editable && <li>Para editar, isole o dente e use Editar dente: marque as faces clicando no próprio dente, escolha até onde a cárie chegou e a posição. Salvar cria uma nova versão assinada do odontograma.</li>}
            {editable && <li>No dente isolado, a Caneta marca à mão onde há cárie, na superfície ou na face do corte, e a Borracha apaga. É um auxílio ao exame (a tomografia detalha mais); a marcação entra no odontograma ao salvar e assinar.</li>}
            {editable && aiReady && <li>Atualizar modelo lê com IA (Claude, da Anthropic) a radiografia mais recente da ficha. A imagem vai para esse serviço sem nome nem CPF; as sugestões só entram no prontuário depois de revisadas e assinadas.</li>}
            <li>Camadas, de fora para dentro: Gengiva mostra a boca como se vê; Osso tira a gengiva e mostra o osso que sustenta os dentes; Raízes deixa o osso transparente.</li>
            <li>Dentes ausentes não aparecem.</li>
          </ul>
          <Link to={`/pacientes/${patient.id}/odontograma`}>Abrir o odontograma</Link>
        </aside>
      </div>
      {confirm && (
        <ConfirmDialog title="Assinar odontograma"
          message={reviewing
            ? 'As sugestões escolhidas entram numa nova versão assinada do odontograma, em seu nome. Depois de assinada, ela não pode ser alterada.'
            : 'Depois de assinada, esta versão não pode ser alterada. Mudanças futuras geram uma nova versão assinada.'}
          confirmLabel="Assinar e salvar" busy={busy} onConfirm={signSave} onCancel={() => setConfirm(false)} />
      )}
    </div>
  );
}
