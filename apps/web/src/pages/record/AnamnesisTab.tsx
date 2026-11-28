import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, post } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useSession } from '../../lib/session';
import { Button, Card, EmptyState, ErrorAlert, Skeleton, Textarea, useToast } from '../../components/ui';
import type { Patient } from '../PatientRecord';

interface Question { id: string; text: string; type: 'yesno' | 'text'; alert: boolean; section: string }
interface Template { id: string; version: number; title: string; questions: Question[] }
type Answer = { value: boolean | string | null; note?: string };
interface Response {
  id: string; templateVersion: number; questions: Question[]; answers: Record<string, Answer>;
  signedByName: string; signedByRelation: string; createdAt: string; authorName: string; contentHash: string;
}

function groupBySection(qs: Question[]) {
  const map = new Map<string, Question[]>();
  for (const q of qs) map.set(q.section, [...(map.get(q.section) ?? []), q]);
  return [...map.entries()];
}

/** 04 — Anamnese. Respostas são imutáveis e guardam a versão do modelo (REQ-21). */
export function AnamnesisTab({ patient, readOnly }: { patient: Patient; readOnly: boolean }) {
  const { can } = useSession();
  const toast = useToast();
  const [template, setTemplate] = useState<Template | null>(null);
  const [responses, setResponses] = useState<Response[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, Answer> | null>(null);
  const [confirmSigner, setConfirmSigner] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      const [t, r] = await Promise.all([
        api<{ template: Template }>('/anamnesis/template'),
        api<{ responses: Response[] }>(`/patients/${patient.id}/anamnesis`),
      ]);
      setTemplate(t.template);
      setResponses(r.responses);
      setSelected(r.responses[0]?.id ?? null);
    } catch (err) {
      setError(err);
      setResponses((r) => r ?? []);
    }
  }, [patient.id]);
  useEffect(() => { load(); }, [load]);

  const current = responses?.find((r) => r.id === selected) ?? null;
  const alerts = useMemo(
    () => (current ? current.questions.filter((q) => q.alert && current.answers[q.id]?.value === true) : []),
    [current],
  );
  const signer = patient.isMinor && patient.guardian
    ? `${patient.guardian.name} (responsável, ${patient.guardian.relationship.toLowerCase()})`
    : `${patient.fullName} (paciente)`;
  const canCreate = can('clinical:write') && !readOnly && patient.active && Boolean(template);
  const answered = draft ? Object.values(draft).filter((a) => a.value !== null && a.value !== undefined && a.value !== '').length : 0;

  const setAnswer = (id: string, patch: Partial<Answer>) =>
    setDraft((d) => ({ ...(d ?? {}), [id]: { value: d?.[id]?.value ?? null, ...d?.[id], ...patch } }));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post(`/patients/${patient.id}/anamnesis`, { templateId: template!.id, answers: draft, signerConfirmed: true });
      setDraft(null);
      setConfirmSigner(false);
      toast.show('Anamnese registrada');
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (draft && template) {
    return (
      <Card title={`Nova anamnese: ${template.title} (versão ${template.version})`}
        actions={<span className="subtle num">{answered} de {template.questions.length} respondidas</span>}>
        <div className="stack">
          {groupBySection(template.questions).map(([section, qs]) => (
            <fieldset key={section} className="stack" style={{ gap: 0, border: 0, padding: 0, margin: 0 }}>
              <legend style={{ padding: 0, marginBottom: 6 }}><h3>{section}</h3></legend>
              {qs.map((q) => {
                const a = draft[q.id];
                return (
                  <div key={q.id} className="row wrap" style={{ padding: '10px 0', borderBottom: '1px solid var(--neutral-border)', alignItems: 'flex-start' }}>
                    <div style={{ flex: '1 1 260px', minWidth: 0 }} id={`q-${q.id}`}>
                      {q.text} {q.alert && <span className="tag danger">Gera alerta</span>}
                    </div>
                    {q.type === 'yesno' ? (
                      <div className="row wrap" style={{ gap: 8 }}>
                        <div className="segmented" role="group" aria-labelledby={`q-${q.id}`}>
                          {([['Sim', true], ['Não', false]] as const).map(([label, v]) => (
                            <button key={label} type="button" aria-pressed={a?.value === v} onClick={() => setAnswer(q.id, { value: a?.value === v ? null : v })}>
                              {label}
                            </button>
                          ))}
                        </div>
                        <input className="input" style={{ width: 240, height: 34 }} placeholder="Observação (opcional)" aria-label={`Observação: ${q.text}`}
                          value={a?.note ?? ''} onChange={(e) => setAnswer(q.id, { note: e.target.value })} maxLength={1000} />
                      </div>
                    ) : (
                      <div style={{ flexBasis: '100%' }}>
                        <Textarea aria-labelledby={`q-${q.id}`} value={String(a?.value ?? '')} maxLength={2000}
                          onChange={(e) => setAnswer(q.id, { value: e.target.value })} />
                      </div>
                    )}
                  </div>
                );
              })}
            </fieldset>
          ))}
          <label className="check">
            <input type="checkbox" checked={confirmSigner} onChange={(e) => setConfirmSigner(e.target.checked)} />
            <span>As respostas foram fornecidas e confirmadas por <strong>{signer}</strong>.</span>
          </label>
          <div className="alert info" role="note">
            <span>
              Depois de salva, a anamnese não pode ser alterada; uma nova anamnese cria outro registro. Mantenha a via em papel assinada
              pelo {patient.isMinor ? 'responsável' : 'paciente'} enquanto não houver assinatura com certificado ICP-Brasil.
            </span>
          </div>
          <ErrorAlert error={error} />
          <div className="row">
            <span className="spacer" />
            <button type="button" className="btn" onClick={() => { setDraft(null); setError(null); }}>Cancelar</button>
            <Button variant="primary" disabled={!confirmSigner || answered === 0} busy={busy} busyLabel="Salvando…" onClick={save}>Salvar anamnese</Button>
          </div>
        </div>
      </Card>
    );
  }

  if (!responses) return <Skeleton lines={8} />;

  return (
    <div className="stack">
      {alerts.length > 0 && (
        <div className="alert danger" role="note">
          <div>
            <strong>Alertas clínicos da anamnese mais recente</strong>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {alerts.map((q) => (
                <li key={q.id}>{q.text.replace('?', '')}{current?.answers[q.id]?.note ? `: ${current.answers[q.id].note}` : ''}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className="grid-2">
        <div className="stack">
          {!current ? (
            <EmptyState title="Nenhuma anamnese registrada"
              action={canCreate ? <Button variant="primary" onClick={() => setDraft({})}>Registrar anamnese</Button> : undefined}>
              {!patient.active ? 'Paciente inativo: reative o cadastro para registrar.' : 'A anamnese segue o modelo do consultório e guarda a versão usada.'}
            </EmptyState>
          ) : (
            <Card title={`Anamnese de ${formatDateTime(current.createdAt)}`} actions={<span className="subtle">Modelo versão {current.templateVersion}</span>}>
              <div className="stack">
                {groupBySection(current.questions).map(([section, qs]) => (
                  <div key={section}>
                    <h3 style={{ marginBottom: 6 }}>{section}</h3>
                    <div className="table-wrap">
                      <table className="table">
                        <tbody>
                          {qs.map((q) => {
                            const a = current.answers[q.id];
                            const yes = a?.value === true;
                            return (
                              <tr key={q.id}>
                                <td>{q.text}</td>
                                <td style={{ width: 90 }}>
                                  {q.type === 'yesno'
                                    ? <span className={`tag ${yes ? (q.alert ? 'danger' : 'warning') : ''}`}>{a?.value == null ? '—' : yes ? 'Sim' : 'Não'}</span>
                                    : null}
                                </td>
                                <td className="muted">{q.type === 'text' ? String(a?.value ?? '—') : a?.note ?? ''}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
                <p className="subtle">
                  Registrada por {current.authorName}. Confirmada por {current.signedByName} ({current.signedByRelation}). Hash de integridade:{' '}
                  <span className="mono">{current.contentHash.slice(0, 16)}…</span>
                </p>
              </div>
            </Card>
          )}
        </div>
        <div className="stack">
          <Card title="Anamneses registradas" actions={canCreate && current && (
            <Button size="sm" variant="primary" icon="plus" onClick={() => setDraft({})}>Nova anamnese</Button>
          )}>
            {responses.length === 0 ? <p className="muted">Nenhuma ainda.</p> : (
              <div className="stack" style={{ gap: 6 }}>
                {responses.map((r) => (
                  <button key={r.id} className="clinic-option" style={{ padding: 10, borderColor: r.id === selected ? 'var(--brand-primary)' : undefined }}
                    onClick={() => setSelected(r.id)} aria-pressed={r.id === selected}>
                    <div style={{ flex: 1 }}>
                      <strong>{formatDateTime(r.createdAt)}</strong>
                      <div className="subtle">Modelo versão {r.templateVersion}, por {r.authorName}</div>
                    </div>
                  </button>
                ))}
              </div>
            )}
            {!patient.active && can('clinical:write') && <p className="subtle" style={{ marginTop: 10 }}>Paciente inativo: novas anamneses ficam bloqueadas até a reativação.</p>}
            <ErrorAlert error={error} />
          </Card>
        </div>
      </div>
    </div>
  );
}
