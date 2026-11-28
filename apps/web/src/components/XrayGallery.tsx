import { useCallback, useEffect, useRef, useState } from 'react';
import { api, post } from '../lib/api';
import { formatDate, formatDateTime } from '../lib/format';
import { Icon } from './Icon';
import { Button, ErrorAlert, Field, Input, Modal, Skeleton, Textarea, useToast } from './ui';

interface Attachment {
  id: string;
  title: string | null;
  takenOn: string | null;
  mime: string;
  size: number;
  createdAt: string;
  createdByName: string;
}

/** Busca a imagem com o cabeçalho da API (proteção CSRF) e mostra como blob; nada fica em cache no navegador. */
export function useAttachmentImage(patientId: string, id: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    fetch(`/api/patients/${patientId}/attachments/${id}/file`, { credentials: 'same-origin', headers: { 'x-fichaclin': '1' } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!b || !alive) return;
        objectUrl = URL.createObjectURL(b);
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [patientId, id]);
  return url;
}

function Thumb({ patientId, a, onOpen }: { patientId: string; a: Attachment; onOpen: () => void }) {
  const url = useAttachmentImage(patientId, a.id);
  const label = a.title || 'Radiografia';
  return (
    <button type="button" className="xray-thumb" onClick={onOpen} aria-label={`Abrir ${label}${a.takenOn ? ` de ${formatDate(a.takenOn)}` : ''}`}>
      <span className="xray-frame">{url ? <img src={url} alt="" /> : <span className="spinner" aria-hidden="true" />}</span>
      <span className="xray-caption"><strong>{label}</strong><small>{formatDate(a.takenOn ?? a.createdAt)}</small></span>
    </button>
  );
}

function Viewer({ patientId, items, index, editable, onIndex, onClose, onRemoved }: {
  patientId: string; items: Attachment[]; index: number; editable: boolean;
  onIndex: (i: number) => void; onClose: () => void; onRemoved: () => void;
}) {
  const a = items[index];
  const url = useAttachmentImage(patientId, a.id);
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const toast = useToast();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' && index < items.length - 1) onIndex(index + 1);
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [index, items.length, onIndex]);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await post(`/patients/${patientId}/attachments/${a.id}/remove`, { reason: reason.trim() || null });
      toast.show('Radiografia retirada da ficha (continua guardada)');
      onRemoved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={a.title || 'Radiografia'} wide onClose={onClose} footer={<>
      {editable && !removing && <button type="button" className="btn btn-ghost" onClick={() => setRemoving(true)}>Retirar da ficha</button>}
      <span className="spacer" />
      <button type="button" className="btn" disabled={index === 0} onClick={() => onIndex(index - 1)} aria-label="Radiografia anterior">
        <Icon name="chevronLeft" size={16} />
      </button>
      <span className="subtle tnum">{index + 1} de {items.length}</span>
      <button type="button" className="btn" disabled={index === items.length - 1} onClick={() => onIndex(index + 1)} aria-label="Próxima radiografia">
        <Icon name="chevronRight" size={16} />
      </button>
    </>}>
      <div className="stack" style={{ gap: 12 }}>
        <div className="xray-view">{url ? <img src={url} alt={a.title || 'Radiografia'} /> : <Skeleton lines={3} />}</div>
        <p className="subtle">
          {a.takenOn ? `Exame de ${formatDate(a.takenOn)}. ` : ''}Anexada por {a.createdByName} em {formatDateTime(a.createdAt)}.
        </p>
        {removing && (
          <div className="alert warning" role="note">
            <div className="stack" style={{ gap: 8, width: '100%' }}>
              <span>A imagem sai da ficha, mas continua guardada com o prontuário. A retirada fica na Auditoria.</span>
              <Field label="Justificativa (opcional)">
                <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: imagem de outro paciente" />
              </Field>
              <ErrorAlert error={error} />
              <div className="row">
                <button type="button" className="btn" onClick={() => setRemoving(false)}>Voltar</button>
                <Button variant="danger" busy={busy} onClick={remove}>Retirar da ficha</Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function UploadDialog({ patientId, onClose, onDone }: { patientId: string; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [takenOn, setTakenOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const toast = useToast();

  async function send() {
    setError(null);
    if (!file) return setError(new Error('Escolha a imagem da radiografia.'));
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return setError(new Error('Use uma imagem PNG, JPEG ou WebP.'));
    if (file.size > 8 * 1024 * 1024) return setError(new Error('A imagem deve ter no máximo 8 MB.'));
    setBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
        r.readAsDataURL(file);
      });
      await post(`/patients/${patientId}/attachments`, { dataUrl, title: title.trim() || null, takenOn: takenOn || null });
      toast.show('Radiografia anexada');
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Anexar radiografia" onClose={onClose} closeOnBackdrop={false} footer={<>
      <button type="button" className="btn" data-close onClick={onClose}>Cancelar</button>
      <Button variant="primary" busy={busy} busyLabel="Enviando…" onClick={send}>Anexar</Button>
    </>}>
      <div className="stack" style={{ gap: 14 }}>
        <Field label="Imagem" hint="PNG, JPEG ou WebP, até 8 MB. Exporte do aparelho de raio X como imagem.">
          <input className="input" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ paddingTop: 7 }} />
        </Field>
        <div className="form-grid">
          <Field className="col-8" label="Descrição (opcional)"><Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Ex.: Panorâmica, periapical 36" /></Field>
          <Field className="col-4" label="Data do exame"><Input type="date" value={takenOn} onChange={(e) => setTakenOn(e.target.value)} /></Field>
        </div>
        <ErrorAlert error={error} />
      </div>
    </Modal>
  );
}

/**
 * Radiografias da ficha (opcional), abaixo do odontograma: carrossel de miniaturas, visualização ampliada com
 * navegação e envio. Só para quem tem acesso clínico (a API confere). Nada é apagado: "retirar" só esconde.
 */
export function XrayGallery({ patientId, editable }: { patientId: string; editable: boolean }) {
  const [items, setItems] = useState<Attachment[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const strip = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ attachments: Attachment[] }>(`/patients/${patientId}/attachments`)).attachments);
    } catch (err) {
      setError(err);
    }
  }, [patientId]);
  useEffect(() => { load(); }, [load]);

  const scroll = (dir: 1 | -1) => strip.current?.scrollBy({ left: dir * strip.current.clientWidth * 0.8, behavior: 'smooth' });

  return (
    <section className="block xray-gallery" aria-label="Radiografias">
      <div className="block-head">
        <h2>Radiografias {items && items.length > 0 && <span className="tag">{items.length}</span>}</h2>
        <div className="row">
          {items && items.length > 3 && (
            <>
              <button type="button" className="icon-btn" onClick={() => scroll(-1)} aria-label="Ver anteriores"><Icon name="chevronLeft" size={16} /></button>
              <button type="button" className="icon-btn" onClick={() => scroll(1)} aria-label="Ver próximas"><Icon name="chevronRight" size={16} /></button>
            </>
          )}
          {editable && <Button size="sm" icon="upload" onClick={() => setUploading(true)}>Anexar radiografia</Button>}
        </div>
      </div>
      <div className="block-body">
        <ErrorAlert error={error} />
        {!items ? <Skeleton lines={2} /> : items.length === 0 ? (
          <p className="muted">Nenhuma radiografia anexada.{editable ? ' Anexe imagens exportadas do aparelho para consultar junto do odontograma.' : ''}</p>
        ) : (
          <div className="xray-strip" ref={strip}>
            {items.map((a, i) => <Thumb key={a.id} patientId={patientId} a={a} onOpen={() => setOpen(i)} />)}
          </div>
        )}
      </div>
      {open !== null && items && items[open] && (
        <Viewer patientId={patientId} items={items} index={open} editable={editable} onIndex={setOpen} onClose={() => setOpen(null)}
          onRemoved={() => { setOpen(null); load(); }} />
      )}
      {uploading && <UploadDialog patientId={patientId} onClose={() => setUploading(false)} onDone={() => { setUploading(false); load(); }} />}
    </section>
  );
}
