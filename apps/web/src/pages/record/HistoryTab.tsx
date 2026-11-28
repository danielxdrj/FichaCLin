import { useCallback, useEffect, useState } from 'react';
import { api, post, put } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useSession } from '../../lib/session';
import { Icon } from '../../components/Icon';
import { Button, Card, ConfirmDialog, EmptyState, ErrorAlert, Field, Input, Skeleton, Status, Textarea, useToast } from '../../components/ui';
import { STATUS, facesText, marksText, positionText, type ToothState } from '../../components/Tooth';
import type { Patient } from '../PatientRecord';

interface Entry {
  id: string; kind: 'evolution' | 'odontogram' | 'addendum'; content: any; authorId: string; authorName: string; authorCro: string | null;
  amendsId: string | null; createdAt: string; signedAt: string | null; contentHash: string | null; signatureMethod: string | null;
}

const METHOD: Record<string, string> = { 'simples-2fa': 'assinatura simples com verificação em duas etapas', simples: 'assinatura simples', 'icp-brasil': 'ICP-Brasil' };

/** 06 — Histórico e evolução (REQ-19, REQ-04). Assinado = selado; rascunho = editável só pelo autor. */
export function HistoryTab({ patient, readOnly }: { patient: Patient; readOnly: boolean }) {
  const { can, me } = useSession();
  const toast = useToast();
  const editable = can('clinical:write') && !readOnly && patient.active;
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [form, setForm] = useState({ title: '', text: '' });
  const [editing, setEditing] = useState<{ id: string; title: string; text: string } | null>(null);
  const [addendumFor, setAddendumFor] = useState<string | null>(null);
  const [addendum, setAddendum] = useState('');
  const [toSign, setToSign] = useState<string | null>(null);
  const [verified, setVerified] = useState<Record<string, boolean | 'checking'>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      setEntries((await api<{ entries: Entry[] }>(`/patients/${patient.id}/entries`)).entries);
    } catch (err) {
      setError(err);
      setEntries((e) => e ?? []);
    }
  }, [patient.id]);
  useEffect(() => { load(); }, [load]);

  async function run(key: string, fn: () => Promise<unknown>, done: string) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      toast.show(done);
      await load();
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function verify(id: string) {
    setVerified((v) => ({ ...v, [id]: 'checking' }));
    try {
      const r = await api<{ valid: boolean }>(`/entries/${id}/verify`);
      setVerified((v) => ({ ...v, [id]: r.valid }));
    } catch (err) {
      setError(err);
      setVerified((v) => { const n = { ...v }; delete n[id]; return n; });
    }
  }

  if (!entries) return <Skeleton lines={8} />;
  const main = entries.filter((e) => e.kind !== 'addendum').reverse();
  const addenda = (id: string) => entries.filter((e) => e.amendsId === id);
  const valid = form.title.trim().length >= 2 && form.text.trim().length >= 2;

  return (
    <div className="grid-2">
      <div className="stack">
        {editable && (
          <Card title="Nova evolução">
            <div className="stack">
              <Field label="Título"><Input value={form.title} maxLength={200} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Ex.: Restauração 36" /></Field>
              <Field label="Descrição do atendimento"><Textarea value={form.text} maxLength={20000} onChange={(e) => setForm({ ...form, text: e.target.value })} rows={5} /></Field>
              <p className="subtle">Autor, CRO, data e hora entram automaticamente.</p>
              <div className="row wrap">
                <Button disabled={!valid} busy={busy === 'draft'} onClick={async () => { if (await run('draft', () => post(`/patients/${patient.id}/entries`, { kind: 'evolution', content: form, sign: false }), 'Rascunho salvo')) setForm({ title: '', text: '' }); }}>
                  Salvar rascunho
                </Button>
                <Button variant="primary" disabled={!valid} onClick={() => setToSign('new')}>Salvar e assinar</Button>
              </div>
            </div>
          </Card>
        )}
        <Card title="Linha do tempo" bodyClass="card-body">
          {main.length === 0 && <EmptyState title="Nenhum registro clínico">As evoluções e as versões do odontograma aparecem aqui, da mais recente para a mais antiga.</EmptyState>}
          <div className="timeline">
            {main.map((e) => {
              const mine = e.authorId === me?.user.id;
              return (
                <article key={e.id} className={`tl-item${e.signedAt ? '' : ' draft'}`} aria-label={e.signedAt ? 'Registro assinado' : 'Rascunho'}>
                  <div className="tl-date">
                    <strong>{new Date(e.createdAt).toLocaleDateString('pt-BR')}</strong>
                    {new Date(e.createdAt).toLocaleTimeString('pt-BR', { timeStyle: 'short' })}
                  </div>
                  <div className="stack" style={{ gap: 6, minWidth: 0 }}>
                    <div className="row wrap">
                      <strong>{e.kind === 'odontogram' ? 'Odontograma atualizado' : e.content.title}</strong>
                      {e.signedAt
                        ? <span className="seal"><Icon name="shieldCheck" size={14} /> Assinado</span>
                        : <Status tone="warn">Rascunho{mine ? '' : ` de ${e.authorName}`}</Status>}
                    </div>
                    {editing?.id === e.id ? (
                      <div className="stack" style={{ gap: 8 }}>
                        <Input aria-label="Título" value={editing.title} maxLength={200} onChange={(ev) => setEditing({ ...editing, title: ev.target.value })} />
                        <Textarea aria-label="Descrição" value={editing.text} maxLength={20000} onChange={(ev) => setEditing({ ...editing, text: ev.target.value })} rows={5} />
                        <div className="row">
                          <button className="btn btn-sm" onClick={() => setEditing(null)}>Cancelar</button>
                          <Button size="sm" variant="primary" busy={busy === `edit-${e.id}`}
                            onClick={async () => { if (await run(`edit-${e.id}`, () => put(`/entries/${e.id}`, { content: { title: editing.title, text: editing.text } }), 'Rascunho atualizado')) setEditing(null); }}>
                            Salvar rascunho
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {e.kind === 'evolution' && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{e.content.text}</p>}
                        {e.kind === 'odontogram' && (
                          <p className="muted">
                            {Object.entries(e.content.teeth as Record<string, ToothState>)
                              .map(([n, t]) => {
                                const extra = [positionText(t), marksText(t)].filter(Boolean).join(', ');
                                return `${n}: ${STATUS[t.status]?.label ?? t.status}${facesText(t)}${extra ? ` — ${extra}` : ''}`;
                              })
                              .join('; ') || 'Sem alterações marcadas'}
                          </p>
                        )}
                      </>
                    )}
                    <span className="subtle">
                      {e.authorName}{e.authorCro ? `, ${e.authorCro}` : ''}
                      {e.signedAt ? `. Assinado em ${formatDateTime(e.signedAt)} (${METHOD[e.signatureMethod ?? ''] ?? e.signatureMethod}).` : '. Só quem escreveu pode editar e assinar.'}
                    </span>
                    {addenda(e.id).map((a) => (
                      <div key={a.id} className="addendum">
                        <strong>Adendo</strong> <span className="subtle">{a.authorName}, {formatDateTime(a.signedAt)}</span>
                        <p style={{ whiteSpace: 'pre-wrap' }}>{a.content.text}</p>
                      </div>
                    ))}
                    <div className="row wrap" style={{ gap: 6 }}>
                      {e.signedAt && (
                        <button className="btn btn-sm btn-ghost" onClick={() => verify(e.id)} disabled={verified[e.id] === 'checking'}>
                          {verified[e.id] === undefined && <><Icon name="shield" size={14} /> Conferir integridade</>}
                          {verified[e.id] === 'checking' && 'Conferindo…'}
                          {verified[e.id] === true && <><Icon name="check" size={14} /> Conteúdo igual ao assinado</>}
                          {verified[e.id] === false && <><Icon name="alert" size={14} /> Conteúdo diferente do assinado</>}
                        </button>
                      )}
                      {editable && e.signedAt && (
                        <button className="btn btn-sm" onClick={() => { setAddendumFor(e.id); setAddendum(''); }}>Adicionar adendo</button>
                      )}
                      {editable && !e.signedAt && mine && e.kind === 'evolution' && editing?.id !== e.id && (
                        <button className="btn btn-sm" onClick={() => setEditing({ id: e.id, title: e.content.title, text: e.content.text })}>Editar rascunho</button>
                      )}
                      {editable && !e.signedAt && mine && (
                        <Button size="sm" variant="primary" onClick={() => setToSign(e.id)}>Assinar</Button>
                      )}
                    </div>
                    {addendumFor === e.id && (
                      <div className="stack" style={{ gap: 8 }}>
                        <Textarea aria-label="Texto do adendo" value={addendum} maxLength={20000} onChange={(ev) => setAddendum(ev.target.value)}
                          placeholder="Correção ou complemento. O registro original não é alterado." />
                        <div className="row">
                          <button className="btn btn-sm" onClick={() => setAddendumFor(null)}>Cancelar</button>
                          <Button size="sm" variant="primary" disabled={addendum.trim().length < 2} busy={busy === `add-${e.id}`}
                            onClick={async () => { if (await run(`add-${e.id}`, () => post(`/entries/${e.id}/addendum`, { text: addendum }), 'Adendo assinado')) setAddendumFor(null); }}>
                            Assinar adendo
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </Card>
      </div>
      <div className="stack">
        <div className="alert info" role="note">
          <Icon name="shieldCheck" size={16} />
          <span>
            Assinatura eletrônica simples: login, data e hora e um código de integridade (hash), com verificação em duas etapas quando
            ativada. Registro assinado não muda; correções entram como adendo. Sem certificado ICP-Brasil, mantenha a via em papel
            assinada (Res. CFO 91/2009).
          </span>
        </div>
        {!patient.active && can('clinical:write') && <p className="subtle">Paciente inativo: o histórico fica somente para consulta.</p>}
        <ErrorAlert error={error} />
      </div>
      {toSign && (
        <ConfirmDialog title="Assinar registro"
          message="Depois de assinado, o registro não pode ser alterado nem apagado. Correções só por adendo."
          confirmLabel="Assinar" busy={busy === 'sign'}
          onConfirm={async () => {
            const ok = toSign === 'new'
              ? await run('sign', () => post(`/patients/${patient.id}/entries`, { kind: 'evolution', content: form, sign: true }), 'Evolução assinada')
              : await run('sign', () => post(`/entries/${toSign}/sign`), 'Registro assinado');
            if (ok && toSign === 'new') setForm({ title: '', text: '' });
            setToSign(null);
          }}
          onCancel={() => setToSign(null)} />
      )}
    </div>
  );
}
