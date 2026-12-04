import { useCallback, useEffect, useState } from 'react';
import { api, post } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { useSession } from '../lib/session';
import { Button, Card, ConfirmDialog, ErrorAlert, Input, Select, Skeleton, useToast } from '../components/ui';

interface Question { id: string; text: string; type: 'yesno' | 'text'; alert: boolean; section: string }

function slug(text: string) {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'pergunta';
}

/** 10 — Editor de modelo de anamnese. Salvar publica uma nova versão (REQ-21). */
export function TemplateEditorPage() {
  const { writable } = useSession();
  const toast = useToast();
  const [loaded, setLoaded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [version, setVersion] = useState<number | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  const readOnly = !writable;

  const load = useCallback(async () => {
    try {
      const [t, h] = await Promise.all([api('/anamnesis/template'), api('/anamnesis/templates')]);
      setTitle(t.template?.title ?? 'Anamnese');
      setQuestions(t.template?.questions ?? []);
      setVersion(t.template?.version ?? null);
      setHistory(h.templates);
    } catch (err) {
      setError(err);
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const update = (i: number, patch: Partial<Question>) => setQuestions(questions.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const move = (i: number, d: number) => {
    const next = [...questions];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setQuestions(next);
  };

  function add() {
    const base = 'nova_pergunta';
    let id = base;
    for (let n = 2; questions.some((q) => q.id === id); n++) id = `${base}_${n}`;
    setQuestions([...questions, { id, text: '', type: 'yesno', alert: false, section: questions.at(-1)?.section ?? 'Geral' }]);
  }

  const emptyQuestion = questions.some((q) => q.text.trim().length < 3);

  async function publish() {
    setError(null);
    setBusy(true);
    // Perguntas novas ganham ID a partir do texto; as existentes mantêm o ID (respostas antigas continuam ligadas).
    const used = new Set<string>();
    const qs = questions.map((q) => {
      let id = q.id.startsWith('nova_pergunta') ? slug(q.text) : q.id;
      while (used.has(id)) id = `${id}_2`;
      used.add(id);
      return { ...q, id };
    });
    try {
      const r = await post('/anamnesis/template', { title, questions: qs });
      toast.show(`Versão ${r.version} publicada`);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <>
      <div className="section-head" style={{ marginBottom: 16 }}>
        <div>
          <h2>Modelo de anamnese</h2>
          <p>{version ? `Versão vigente: v${version}. Publicar cria uma nova versão; as anamneses já registradas não mudam.` : 'Nenhum modelo publicado'}</p>
        </div>
        {!readOnly && <Button variant="primary" disabled={!questions.length || emptyQuestion} onClick={() => setConfirming(true)}>Publicar nova versão</Button>}
      </div>
      {emptyQuestion && <p className="subtle" style={{ marginBottom: 12 }}>Preencha o texto de todas as perguntas (mínimo 3 caracteres) antes de publicar.</p>}
      <ErrorAlert error={error} />
      {!loaded && <Skeleton lines={8} />}
      {loaded && <div className="grid-2">
        <Card title={<Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Título do modelo" />}>
          <div className="stack" style={{ gap: 12 }}>
            {/* Perguntas separadas por linhas finas (sem cartão dentro do painel). */}
            <div className="divided-list">
            {questions.map((q, i) => (
              <div key={i} className="divided-item">
                <div className="row wrap">
                  <span className="subtle" style={{ width: 22 }}>{i + 1}.</span>
                  <div style={{ flex: 1, minWidth: 240 }}><Input value={q.text} placeholder="Texto da pergunta" aria-label={`Pergunta ${i + 1}`} maxLength={300} onChange={(e) => update(i, { text: e.target.value })} /></div>
                  <div style={{ width: 130 }}><Select aria-label={`Tipo da pergunta ${i + 1}`} value={q.type} onChange={(e) => update(i, { type: e.target.value as 'yesno' })} options={[['yesno', 'Sim / Não'], ['text', 'Texto livre']]} /></div>
                </div>
                <div className="row wrap" style={{ marginTop: 8, paddingLeft: 34 }}>
                  <div style={{ width: 200 }}><Input value={q.section} placeholder="Seção" aria-label={`Seção da pergunta ${i + 1}`} maxLength={80} onChange={(e) => update(i, { section: e.target.value })} /></div>
                  <label className="row subtle"><input type="checkbox" checked={q.alert} onChange={(e) => update(i, { alert: e.target.checked })} /> "Sim" gera alerta clínico</label>
                  <span className="spacer" />
                  <button className="btn btn-sm btn-ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Subir a pergunta ${i + 1}`}>↑</button>
                  <button className="btn btn-sm btn-ghost" disabled={i === questions.length - 1} onClick={() => move(i, 1)} aria-label={`Descer a pergunta ${i + 1}`}>↓</button>
                  <button className="btn btn-sm btn-ghost" onClick={() => setQuestions(questions.filter((_, j) => j !== i))}>Remover</button>
                </div>
              </div>
            ))}
            </div>
            {!readOnly && <button className="btn" onClick={add}>+ Adicionar pergunta</button>}
          </div>
        </Card>
        <div className="stack">
          <Card title="Versões" bodyClass="">
            <table className="table">
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td><strong>v{h.version}</strong></td>
                    <td>{h.questionCount} perguntas</td>
                    <td className="subtle">{h.createdBy ?? '—'} · {formatDateTime(h.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      </div>}
      {confirming && (
        <ConfirmDialog title="Publicar nova versão" confirmLabel="Publicar" busy={busy} onCancel={() => setConfirming(false)} onConfirm={publish}
          message="As próximas anamneses usam a nova versão. As já registradas continuam exatamente como foram respondidas." />
      )}
    </>
  );
}
