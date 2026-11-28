import { useId } from 'react';
import { Select } from './ui';
import {
  CARIES_DEPTHS, DEPTH_LABEL, ERUPTION_LABEL, FACE_LABEL, FACES, STATUS, normalizeTooth, tiltLabel,
  type CariesDepth, type Eruption, type ToothState,
} from './Tooth';

const DEPTH_OPTIONS: [string, string][] = [['', 'Não informada'], ...CARIES_DEPTHS.map((d): [string, string] => [d, DEPTH_LABEL[d]])];
const ERUPTION_OPTIONS: [Eruption | '', string][] = [['', 'Erupcionado'], ['parcial', ERUPTION_LABEL.parcial], ['incluso', ERUPTION_LABEL.incluso]];

/**
 * Situação do dente, faces afetadas, até onde a cárie chegou em cada face e a posição (semi-incluso ou incluso,
 * inclinação e lesão no ápice). Usado no odontograma e no dente isolado do Modelo 3D (as duas telas gravam a mesma
 * versão assinada do odontograma).
 */
export function ToothStateEditor({ value, onChange, disabled }: { value: ToothState; onChange: (t: ToothState) => void; disabled?: boolean }) {
  const set = (t: ToothState) => onChange(normalizeTooth(t));
  const tiltId = useId();
  return (
    <div className="stack">
      <div className="row wrap" role="group" aria-label="Situação do dente">
        {Object.entries(STATUS).map(([k, s]) => (
          <button key={k} type="button" disabled={disabled} aria-pressed={value.status === k}
            className={`btn btn-sm ${value.status === k ? 'btn-primary' : ''}`}
            onClick={() => set({ ...value, status: k })}>{s.label}</button>
        ))}
      </div>
      {STATUS[value.status]?.byFace && (
        <div className="stack" style={{ gap: 6 }}>
          <span className="field-label">Faces afetadas</span>
          <div className="row wrap" role="group" aria-label="Faces afetadas">
            {FACES.map((f) => (
              <button key={f} type="button" disabled={disabled} aria-pressed={value.faces.includes(f)} title={FACE_LABEL[f]}
                aria-label={`Face ${FACE_LABEL[f]}`}
                className={`btn btn-sm ${value.faces.includes(f) ? 'btn-primary' : ''}`}
                onClick={() => set({ ...value, faces: value.faces.includes(f) ? value.faces.filter((x) => x !== f) : [...value.faces, f] })}>{f}</button>
            ))}
          </div>
          <span className="subtle">M mesial, D distal, V vestibular, L lingual/palatina, O oclusal/incisal.</span>
        </div>
      )}
      {value.status === 'carie' && value.faces.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <span className="field-label">Até onde a cárie chegou</span>
          {value.faces.map((f) => (
            <div key={f} className="depth-row">
              <span>{FACE_LABEL[f]}</span>
              <Select aria-label={`Profundidade da cárie na face ${FACE_LABEL[f]}`} value={value.depth?.[f] ?? ''} disabled={disabled}
                onChange={(e) => set({ ...value, depth: { ...value.depth, [f]: (e.target.value || undefined) as CariesDepth | undefined } })}
                options={DEPTH_OPTIONS} />
            </div>
          ))}
        </div>
      )}
      {value.status !== 'ausente' && (
        <div className="stack" style={{ gap: 6 }}>
          <span className="field-label">Posição</span>
          <div className="row wrap" role="group" aria-label="Erupção do dente">
            {ERUPTION_OPTIONS.map(([k, label]) => (
              <button key={k || 'erupcionado'} type="button" disabled={disabled} aria-pressed={(value.eruption ?? '') === k}
                className={`btn btn-sm ${(value.eruption ?? '') === k ? 'btn-primary' : ''}`}
                onClick={() => set({ ...value, eruption: k || undefined })}>{label}</button>
            ))}
          </div>
          <div className="tilt-row">
            <label htmlFor={tiltId}>Inclinação</label>
            <input id={tiltId} type="range" min={-90} max={90} step={5} value={value.tilt ?? 0} disabled={disabled}
              aria-valuetext={tiltLabel(value.tilt)} onChange={(e) => set({ ...value, tilt: Number(e.target.value) })} />
            <output htmlFor={tiltId}>{tiltLabel(value.tilt)}</output>
          </div>
          <label className="check">
            <input type="checkbox" checked={Boolean(value.periapical)} disabled={disabled}
              onChange={(e) => set({ ...value, periapical: e.target.checked })} />
            <span>Lesão no ápice (periapical)</span>
          </label>
        </div>
      )}
    </div>
  );
}
