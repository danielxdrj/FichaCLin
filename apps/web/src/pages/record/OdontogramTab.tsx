import { useCallback, useEffect, useState } from 'react';
import { api, post } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useSession } from '../../lib/session';
import { Button, Card, ConfirmDialog, ErrorAlert, Input, Select, Skeleton, useToast } from '../../components/ui';
import { STATUS, ToothIcon, isDefaultTooth, normalizeTooth, toothLabel, type ToothState } from '../../components/Tooth';
import { ToothStateEditor } from '../../components/ToothEditor';
import type { Patient } from '../PatientRecord';
import { XrayGallery } from '../../components/XrayGallery';

export { STATUS } from '../../components/Tooth';

interface Procedure { tooth: string; description: string; status: 'planejado' | 'realizado' }
interface Chart { teeth: Record<string, ToothState>; procedures: Procedure[] }

const UPPER = [[18, 17, 16, 15, 14, 13, 12, 11], [21, 22, 23, 24, 25, 26, 27, 28]];
const LOWER = [[48, 47, 46, 45, 44, 43, 42, 41], [31, 32, 33, 34, 35, 36, 37, 38]];

/** 05 — Odontograma. Cada gravação é uma nova versão assinada e imutável (REQ-19); as anteriores ficam no histórico. */
export function OdontogramTab({ patient, readOnly }: { patient: Patient; readOnly: boolean }) {
  const { can, writable } = useSession();
  const toast = useToast();
  const editable = can('clinical:write') && !readOnly && patient.active;
  const [saved, setSaved] = useState<{ content: Chart; authorName: string; authorCro: string; signedAt: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [chart, setChart] = useState<Chart>({ teeth: {}, procedures: [] });
  const [selected, setSelected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [proc, setProc] = useState({ description: '', status: 'planejado' as Procedure['status'] });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      const r = await api(`/patients/${patient.id}/odontogram`);
      setSaved(r.entry);
      setChart(r.entry?.content ?? { teeth: {}, procedures: [] });
      setDirty(false);
    } catch (err) {
      setError(err);
    } finally {
      setLoaded(true);
    }
  }, [patient.id]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!dirty) return;
    const onBefore = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [dirty]);

  const tooth = selected ? chart.teeth[selected] ?? { status: 'higido', faces: [] } : null;
  function update(t: ToothState) {
    const teeth = { ...chart.teeth };
    const next = normalizeTooth(t);
    if (isDefaultTooth(next)) delete teeth[selected!];
    else teeth[selected!] = next;
    setChart({ ...chart, teeth });
    setDirty(true);
  }
  function setProcedures(procedures: Procedure[]) {
    setChart({ ...chart, procedures });
    setDirty(true);
  }

  async function signSave() {
    setBusy(true);
    setError(null);
    try {
      await post(`/patients/${patient.id}/entries`, { kind: 'odontogram', content: chart, sign: true });
      setConfirm(false);
      toast.show('Odontograma salvo e assinado');
      await load();
    } catch (err) {
      setError(err);
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return <Skeleton lines={8} />;

  const renderRow = (quads: number[][], label: string) => (
    <div className="arch" role="group" aria-label={label}>
      {quads.map((q, i) => (
        <div key={i} className="quad">
          {q.map((n) => {
            const st = chart.teeth[String(n)];
            return (
              <button key={n} className={`tooth ${selected === String(n) ? 'selected' : ''}`} onClick={() => setSelected(String(n))} type="button"
                aria-pressed={selected === String(n)} aria-label={toothLabel(n, st)}>
                <small>{n}</small>
                <ToothIcon state={st} tooth={n} />
                <span className="mark" aria-hidden="true">{st ? STATUS[st.status]?.mark : ''}</span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );

  // O mapa ocupa a largura toda (sem rolagem em telas comuns); abaixo, procedimentos e o dente selecionado.
  return (
    <div className="stack">
      <Card title="Odontograma" actions={saved
          ? <span className="subtle">Versão atual assinada por {saved.authorName} ({saved.authorCro}) em {formatDateTime(saved.signedAt)}</span>
          : <span className="subtle">Nenhuma versão assinada ainda</span>}>
          <div className="odonto-scroll" tabIndex={-1}>
            <div className="odonto">
              {renderRow(UPPER, 'Arcada superior')}
              {renderRow(LOWER, 'Arcada inferior')}
            </div>
          </div>
          <p className="odonto-hint">Numeração FDI, dentição permanente. Em cada dente, a mesial fica voltada para o meio e a vestibular para fora da arcada. Em telas estreitas, arraste para os lados para ver todos os dentes.</p>
          <div className="legend" style={{ marginTop: 14 }}>
            {Object.entries(STATUS).map(([k, s]) => (
              <span key={k}><i style={{ background: s.color }} />{s.mark && <b>{s.mark}</b>}{s.label}</span>
            ))}
          </div>
        </Card>
      {/* Radiografias (opcional), logo abaixo do odontograma. */}
      <XrayGallery patientId={patient.id} editable={can('clinical:write') && writable && patient.active} />
      <div className="grid-2">
      <div className="stack">
        <Card title="Procedimentos">
          {chart.procedures.length === 0 ? <p className="muted">Nenhum procedimento. Selecione um dente para planejar ou registrar.</p> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Dente</th><th>Procedimento</th><th>Situação</th>{editable && <th><span className="sr-only">Ações</span></th>}</tr></thead>
                <tbody>
                  {chart.procedures.map((p, i) => (
                    <tr key={i}>
                      <td className="tnum">{p.tooth}</td>
                      <td>{p.description}</td>
                      <td><span className={`tag ${p.status === 'realizado' ? 'success' : 'info'}`}>{p.status === 'realizado' ? 'Realizado' : 'Planejado'}</span></td>
                      {editable && (
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {p.status === 'planejado' && (
                            <button type="button" className="btn btn-sm btn-ghost"
                              onClick={() => setProcedures(chart.procedures.map((x, j) => (j === i ? { ...x, status: 'realizado' } : x)))}>
                              Marcar realizado
                            </button>
                          )}
                          <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remover ${p.description}`}
                            onClick={() => setProcedures(chart.procedures.filter((_, j) => j !== i))}>Remover</button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
      <div className="stack">
        <Card title={selected ? `Dente ${selected}` : 'Selecione um dente'}>
          {!tooth ? <p className="muted">Clique em um dente para ver ou registrar a situação.</p> : (
            <div className="stack">
              <ToothStateEditor value={tooth} onChange={update} disabled={!editable} />
              {editable && (
                <div className="stack" style={{ gap: 8 }}>
                  <span className="field-label">Procedimento no dente {selected}</span>
                  <Input aria-label="Descrição do procedimento" placeholder="Ex.: Restauração em resina" value={proc.description} maxLength={300}
                    onChange={(e) => setProc({ ...proc, description: e.target.value })} />
                  <div className="row">
                    <div style={{ flex: 1 }}>
                      <Select aria-label="Situação do procedimento" value={proc.status} onChange={(e) => setProc({ ...proc, status: e.target.value as Procedure['status'] })}
                        options={[['planejado', 'Planejado'], ['realizado', 'Realizado']]} />
                    </div>
                    <button type="button" className="btn" disabled={proc.description.trim().length < 2} onClick={() => {
                      setProcedures([...chart.procedures, { tooth: selected!, ...proc, description: proc.description.trim() }]);
                      setProc({ description: '', status: 'planejado' });
                    }}>Adicionar</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>
        {editable ? (
          <Card title="Salvar nova versão">
            <p className="subtle" style={{ marginBottom: 12 }}>
              Salvar cria uma nova versão assinada (autor, CRO, data e hora, hash). As versões anteriores continuam no histórico.
            </p>
            <ErrorAlert error={error} />
            <div className="row wrap" style={{ marginTop: 8 }}>
              <Button variant="primary" disabled={!dirty} onClick={() => setConfirm(true)}>Salvar e assinar</Button>
              {dirty && <button type="button" className="btn btn-ghost" onClick={load}>Descartar alterações</button>}
            </div>
          </Card>
        ) : (
          <>
            <ErrorAlert error={error} />
            {!patient.active && can('clinical:write') && <p className="subtle">Paciente inativo: o odontograma fica somente para consulta.</p>}
          </>
        )}
      </div>
      </div>
      {confirm && (
        <ConfirmDialog title="Assinar odontograma"
          message="Depois de assinada, esta versão não pode ser alterada. Mudanças futuras geram uma nova versão assinada."
          confirmLabel="Assinar e salvar" busy={busy} onConfirm={signSave} onCancel={() => setConfirm(false)} />
      )}
    </div>
  );
}
