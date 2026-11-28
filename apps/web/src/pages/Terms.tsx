import { useEffect, useState } from 'react';
import { api, post } from '../lib/api';
import { formatDate } from '../lib/format';
import { useSession } from '../lib/session';
import { Button, ErrorAlert, Skeleton, usePageTitle } from '../components/ui';
import { BrandMark } from '../components/Icon';

interface Doc { id: string; kind: string; version: number; title: string; body: string; publishedAt: string }

/** REQ-03: aceite dos Termos e da Política na 1ª entrada e a cada nova versão. */
export function TermsPage() {
  usePageTitle('Termos de Uso e Privacidade');
  const { refresh } = useSession();
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api<{ documents: Doc[] }>('/legal/pending').then((r) => setDocs(r.documents)).catch(setError);
  }, []);

  const all = Boolean(docs?.length) && docs!.every((d) => checked[d.id]);

  async function accept() {
    setBusy(true);
    try {
      await post('/legal/accept', { documentIds: docs!.map((d) => d.id) });
      await refresh();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  async function logout() {
    await post('/auth/logout').catch(() => {});
    await refresh();
  }

  return (
    <div className="picker">
      <div className="card" style={{ maxWidth: 740, width: '100%' }}>
        <div className="card-head">
          <div className="row"><BrandMark size={26} /><h2>Antes de continuar</h2></div>
          <button className="btn btn-sm btn-ghost" onClick={logout}>Sair</button>
        </div>
        <div className="card-body stack">
          <p className="muted">
            Para continuar, leia e aceite a versão vigente dos documentos abaixo. Registramos data, hora, IP e versão do aceite.
          </p>
          {!docs && !error && <Skeleton lines={6} />}
          {docs?.map((d) => (
            <div key={d.id} className="stack" style={{ gap: 8 }}>
              <div className="row wrap">
                <h3>{d.title}</h3>
                <span className="subtle">Versão {d.version}, publicada em {formatDate(d.publishedAt)}</span>
              </div>
              <div className="legal-doc" tabIndex={0} aria-label={`Texto: ${d.title}`}>{d.body.replace(/\*\*/g, '')}</div>
              <label className="check">
                <input type="checkbox" checked={!!checked[d.id]} onChange={(e) => setChecked({ ...checked, [d.id]: e.target.checked })} />
                <span>Li e aceito {d.kind === 'terms' ? 'os Termos de Uso' : 'a Política de Privacidade'} (versão {d.version}).</span>
              </label>
            </div>
          ))}
          <ErrorAlert error={error} />
          <div className="row">
            <span className="spacer" />
            <Button variant="primary" disabled={!all} busy={busy} onClick={accept}>Aceitar e continuar</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
