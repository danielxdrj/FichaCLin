import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { formatDate, initials } from '../../lib/format';
import { maskCep, maskCnpj, maskPhone } from '../../lib/mask';
import { useClinicApi } from '../../lib/managed';
import { useSession } from '../../lib/session';
import { CLINIC_COLORS, clinicColorHex } from '../../lib/clinic-identity';
import { useWorkspace } from '../../components/WorkspaceLayout';
import {
  Button, Card, ConfirmDialog, ErrorAlert, Field, Input, Modal, Select, Skeleton, Status, useToast,
} from '../../components/ui';

/**
 * Workspace · Clínica · Dados e identidade: dados do controlador (REQ-31), aceite do DPA (REQ-02) e a
 * identidade visual da clínica. Só Masters chegam aqui; conta suspensa fica em somente leitura.
 */
export function ClinicDataTab() {
  const { api, put, post, clinicId } = useClinicApi();
  const { overview, reload } = useWorkspace();
  const { refresh } = useSession();
  const toast = useToast();
  const editable = overview.account.writable;
  const [c, setC] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [dpa, setDpa] = useState<{ body: string; title: string; version: number } | null>(null);
  const [dpaBusy, setDpaBusy] = useState(false);

  const load = useCallback(() => { api('/clinic').then(setC).catch(setError); }, [api]);
  useEffect(load, [load]);

  if (!c) return error ? <ErrorAlert error={error} /> : <Skeleton lines={8} />;
  const set = (k: string, v: unknown) => setC({ ...c, [k]: v });
  const setAddr = (k: string, v: string) => setC({ ...c, address: { ...c.address, [k]: v } });

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await put('/clinic', c);
      toast.show('Dados da unidade salvos');
      // O nome aparece na visão geral da conta e, para quem atende nela, no menu do Sistema.
      await Promise.all([reload(), refresh()]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function acceptDpa() {
    setDpaBusy(true);
    try {
      await post('/clinic/dpa/accept', { documentId: c.dpa.id });
      setDpa(null);
      toast.show('DPA aceito em nome da clínica');
      load();
    } catch (err) {
      setError(err);
    } finally {
      setDpaBusy(false);
    }
  }

  return (
    <form className="grid-2" onSubmit={save}>
      <div className="stack">
        <Card title="Dados da unidade">
          {!editable && <p className="subtle" style={{ marginBottom: 12 }}>A conta está em somente leitura: os dados não podem ser alterados agora.</p>}
          <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }}>
            <ClinicFields c={c} set={set} setAddr={setAddr} />
          </fieldset>
          {editable && (
            <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
              <Button type="submit" variant="primary" busy={busy} busyLabel="Salvando…">Salvar alterações</Button>
            </div>
          )}
          <div style={{ marginTop: 12 }}><ErrorAlert error={error} /></div>
        </Card>
      </div>
      <div className="stack">
        <Card title="Acordo de Tratamento de Dados (DPA)">
          {!c.dpa ? <p className="muted">Nenhum DPA publicado.</p> : (
            <div className="stack">
              <div className="row wrap">
                {c.dpa.acceptedAt
                  ? <Status tone="ok">Aceito por {c.dpa.acceptedBy} em {formatDate(c.dpa.acceptedAt)}</Status>
                  : <Status tone="warn">Aguardando aceite</Status>}
                <span className="subtle">Versão {c.dpa.version}</span>
              </div>
              <p className="subtle">Define o Fichaclin como operador e a clínica como controladora dos dados dos pacientes.</p>
              <div>
                <button type="button" className="btn btn-sm" onClick={async () => setDpa(await api('/legal/dpa'))}>
                  {c.dpa.acceptedAt ? 'Ler o DPA' : 'Ler e aceitar o DPA'}
                </button>
              </div>
            </div>
          )}
        </Card>
        <ClinicIdentityCard clinicId={clinicId ?? c.id} clinicName={c.name || 'Unidade'} accentColor={c.accentColor ?? null} hasLogo={Boolean(c.hasLogo)} />
      </div>
      {dpa && (
        <Modal title={`${dpa.title} (versão ${dpa.version})`} wide onClose={() => setDpa(null)} footer={<>
          <button type="button" className="btn" data-close onClick={() => setDpa(null)}>Fechar</button>
          {!c.dpa?.acceptedAt && (
            <Button variant="primary" busy={dpaBusy} onClick={acceptDpa}>Aceitar em nome da clínica</Button>
          )}
        </>}>
          <div className="legal-doc" style={{ maxHeight: '55vh' }}>{dpa.body.replace(/\*\*/g, '')}</div>
        </Modal>
      )}
    </form>
  );
}

/**
 * Dados cadastrais: da CLÍNICA (a empresa, `kind="clinica"`) ou de uma UNIDADE (padrão). A unidade tem o CNPJ da
 * filial (opcional) e a base legal dos lembretes; a clínica, o CNPJ da empresa.
 */
export function ClinicFields({ c, set, setAddr, autoFocus, kind = 'unidade', required: req = false }: {
  c: any; set: (k: string, v: unknown) => void; setAddr: (k: string, v: string) => void; autoFocus?: boolean;
  kind?: 'clinica' | 'unidade';
  /** Cadastro da clínica: CNPJ, contatos, endereço e responsável técnico passam a ser obrigatórios. */
  required?: boolean;
}) {
  const unit = kind === 'unidade';
  const star = (label: string) => (req ? `${label} *` : label);
  return (
    <div className="form-grid">
      <Field className="col-6" label={unit ? 'Nome da unidade *' : 'Nome da clínica *'}
        hint={unit ? 'Aparece no menu do Sistema, na troca de unidade e nos documentos exportados.' : 'Aparece no Workspace e identifica a clínica.'}>
        <Input autoFocus={autoFocus} value={c.name ?? ''} onChange={(e) => set('name', e.target.value)} required />
      </Field>
      <Field className="col-6" label="Razão social"><Input value={c.legalName ?? ''} onChange={(e) => set('legalName', e.target.value)} /></Field>
      <Field className="col-4" label={unit ? 'CNPJ da unidade' : star('CNPJ')} hint={unit ? 'Se a unidade for filial com CNPJ próprio.' : undefined}>
        <Input value={c.cnpj ?? ''} inputMode="numeric" placeholder={req ? '00.000.000/0000-00' : undefined} onChange={(e) => set('cnpj', maskCnpj(e.target.value))} required={req} />
      </Field>
      <Field className="col-4" label={star('Telefone')}><Input value={c.phone ?? ''} inputMode="tel" onChange={(e) => set('phone', maskPhone(e.target.value))} required={req} /></Field>
      <Field className="col-4" label={star('E-mail')}><Input type="email" value={c.email ?? ''} onChange={(e) => set('email', e.target.value)} required={req} /></Field>
      <Field className="col-8" label={star('Responsável técnico')}><Input value={c.techLeadName ?? ''} onChange={(e) => set('techLeadName', e.target.value)} required={req} /></Field>
      <Field className="col-4" label={star('CRO do responsável')}><Input value={c.techLeadCro ?? ''} placeholder={req ? 'CRO-RJ 12345' : undefined} onChange={(e) => set('techLeadCro', e.target.value)} required={req} /></Field>
      <Field className="col-3" label={star('CEP')}><Input value={c.address?.cep ?? ''} inputMode="numeric" onChange={(e) => setAddr('cep', maskCep(e.target.value))} required={req} /></Field>
      <Field className="col-6" label={star('Rua')}><Input value={c.address?.street ?? ''} onChange={(e) => setAddr('street', e.target.value)} required={req} /></Field>
      <Field className="col-3" label={star('Número')}><Input value={c.address?.number ?? ''} onChange={(e) => setAddr('number', e.target.value)} required={req} /></Field>
      {req && <Field className="col-4" label="Complemento"><Input value={c.address?.complement ?? ''} onChange={(e) => setAddr('complement', e.target.value)} /></Field>}
      <Field className="col-4" label={star('Bairro')}><Input value={c.address?.district ?? ''} onChange={(e) => setAddr('district', e.target.value)} required={req} /></Field>
      <Field className={req ? 'col-3' : 'col-6'} label={star('Cidade')}><Input value={c.address?.city ?? ''} onChange={(e) => setAddr('city', e.target.value)} required={req} /></Field>
      <Field className={req ? 'col-1' : 'col-2'} label={star('UF')}><Input value={c.address?.state ?? ''} maxLength={2} onChange={(e) => setAddr('state', e.target.value.toUpperCase())} required={req} /></Field>
      {unit && (
        <Field className="col-12" label="Base legal para lembretes de consulta"
          hint="Decisão da clínica (controlador). O Fichaclin apenas registra a escolha.">
          <Select value={c.reminderLegalBasis ?? ''} onChange={(e) => set('reminderLegalBasis', e.target.value || null)}
            options={[['', 'Não definido'], ['tutela_saude', 'Tutela da saúde (parte do atendimento)'], ['consentimento', 'Consentimento do paciente']]} />
        </Field>
      )}
    </div>
  );
}

/** Lê um arquivo ou uma resposta da API como endereço `data:` (o formato de imagem que a política de conteúdo aceita). */
function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    r.readAsDataURL(blob);
  });
}

/**
 * O logotipo é servido para a clínica da sessão; aqui a clínica vai no cabeçalho, que uma tag <img> não envia.
 * Por isso a imagem é baixada pela API e mostrada como `data:`. `stamp` muda a cada troca do arquivo.
 */
function useLogoUrl(clinicId: string, stamp: number | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (stamp === null) return;
    let alive = true;
    // Sem cache do navegador: o endereço é o mesmo para todas as clínicas (o que muda é o cabeçalho).
    fetch('/api/clinic/logo', { credentials: 'same-origin', cache: 'no-store', headers: { 'x-fichaclin': '1', 'x-fichaclin-clinic': clinicId } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => (blob ? toDataUrl(blob) : null))
      .then((dataUrl) => { if (alive) setUrl(dataUrl); })
      .catch(() => { /* sem imagem: a tela mostra o monograma */ });
    return () => { alive = false; };
  }, [clinicId, stamp]);
  return url;
}

/**
 * Identidade INSTITUCIONAL da clínica (recurso do plano da conta): logotipo e cor da marca. Aparecem para toda a
 * equipe no monograma do menu e nos prontuários exportados; não mudam as cores da interface de ninguém (essas são
 * escolha pessoal, em Aparência).
 */
function ClinicIdentityCard({ clinicId, clinicName, accentColor, hasLogo: initialHasLogo }: {
  clinicId: string; clinicName: string; accentColor: string | null; hasLogo: boolean;
}) {
  const { put, del } = useClinicApi();
  const { overview } = useWorkspace();
  const { refresh } = useSession();
  const toast = useToast();
  const [brandKey, setBrandKey] = useState(accentColor);
  const [hasLogo, setHasLogo] = useState(initialHasLogo);
  const [stamp, setStamp] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const branding = overview.account.features.includes('branding');
  const canBrand = branding && overview.account.writable;
  const logoUrl = useLogoUrl(clinicId, branding && hasLogo ? stamp : null);
  const brandHex = clinicColorHex(brandKey);

  async function setBrandColor(key: string | null) {
    setBusy('color');
    setError(null);
    try {
      await put('/clinic/appearance', { accentColor: key });
      setBrandKey(key);
      await refresh(); // quem atende nesta clínica vê a marca no menu do Sistema
      toast.show(key ? 'Cor da marca atualizada' : 'Cor da marca removida');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    setError(null);
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return setError(new Error('Use uma imagem PNG, JPEG ou WebP.'));
    if (file.size > 512 * 1024) return setError(new Error('O logotipo deve ter no máximo 512 KB.'));
    setBusy('logo');
    try {
      await put('/clinic/logo', { dataUrl: await toDataUrl(file) });
      setHasLogo(true);
      setStamp((s) => s + 1);
      await refresh();
      toast.show('Logotipo enviado');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function removeLogo() {
    setBusy('remove');
    try {
      await del('/clinic/logo');
      setHasLogo(false);
      await refresh();
      setConfirmRemove(false);
      toast.show('Logotipo removido');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title="Identidade visual da unidade">
      <div className="stack" style={{ gap: 16 }}>
        <p className="subtle">
          Vale para toda a equipe: aparece no menu e nos prontuários exportados e impressos. Não muda as cores da
          interface, que cada pessoa escolhe em Aparência.
        </p>
        {!branding ? (
          <div className="alert info" role="note"><span>A identidade visual não está incluída no plano atual da conta. Fale com o suporte.</span></div>
        ) : (
          <>
            <div className="identity-preview" aria-hidden="true">
              <div className={`clinic-mark${logoUrl ? ' has-logo' : ''}`}
                style={!logoUrl && brandHex ? { background: brandHex, color: '#ffffff' } : undefined}>
                {logoUrl ? <img src={logoUrl} alt="" /> : initials(clinicName)}
              </div>
              <strong>{clinicName}</strong>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <h3>Logotipo</h3>
              <div className="row" style={{ alignItems: 'center' }}>
                <div className="logo-preview">
                  {logoUrl ? <img src={logoUrl} alt="Logotipo atual da unidade" /> : hasLogo ? 'Carregando…' : 'Sem logotipo'}
                </div>
                <div className="stack" style={{ gap: 6 }}>
                  <span className="subtle">PNG, JPEG ou WebP, até 512 KB. Fundo transparente fica melhor.</span>
                  {canBrand && (
                    <div className="row wrap">
                      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" id="logo-file"
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }} />
                      <Button icon="upload" busy={busy === 'logo'} onClick={() => fileRef.current?.click()}>{hasLogo ? 'Trocar' : 'Enviar logotipo'}</Button>
                      {hasLogo && <button type="button" className="btn btn-ghost" onClick={() => setConfirmRemove(true)}>Remover</button>}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <h3>Cor da marca</h3>
              <div className="swatches" role="group" aria-label="Cor da marca da unidade">
                {CLINIC_COLORS.map((color) => (
                  <button key={color.key} type="button" className="swatch" aria-pressed={brandKey === color.key} disabled={!canBrand || busy === 'color'}
                    onClick={() => setBrandColor(color.key)}>
                    <i style={{ background: color.hex }} aria-hidden="true" />{color.label}
                  </button>
                ))}
              </div>
              {canBrand && brandKey && (
                <div><button type="button" className="btn-link" disabled={busy === 'color'} onClick={() => setBrandColor(null)}>Usar sem cor da marca</button></div>
              )}
            </div>
          </>
        )}
        <ErrorAlert error={error} />
      </div>
      {confirmRemove && (
        <ConfirmDialog title="Remover logotipo" message="O menu e os documentos exportados voltam a mostrar o nome da unidade."
          confirmLabel="Remover" danger busy={busy === 'remove'} onConfirm={removeLogo} onCancel={() => setConfirmRemove(false)} />
      )}
    </Card>
  );
}
