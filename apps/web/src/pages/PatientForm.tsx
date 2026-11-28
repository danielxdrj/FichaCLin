import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, post, put } from '../lib/api';
import { ageFrom } from '../lib/format';
import { isValidCpf, maskCep, maskCpfInput, maskPhone } from '../lib/mask';
import { Button, Card, ErrorAlert, Field, Input, PageHead, Select, Skeleton, Textarea, useToast } from '../components/ui';

type Consents = { marketing: boolean; image: boolean; research: boolean };
interface Form {
  fullName: string; socialName: string; birthDate: string; cpf: string; sex: string; profession: string; maritalStatus: string;
  phone: string; email: string; notes: string;
  address: { cep: string; street: string; number: string; complement: string; district: string; city: string; state: string };
  guardian: { name: string; cpf: string; relationship: string; phone: string };
  consents: Consents;
}

const EMPTY: Form = {
  fullName: '', socialName: '', birthDate: '', cpf: '', sex: '', profession: '', maritalStatus: '', phone: '', email: '', notes: '',
  address: { cep: '', street: '', number: '', complement: '', district: '', city: '', state: '' },
  guardian: { name: '', cpf: '', relationship: '', phone: '' },
  consents: { marketing: false, image: false, research: false },
};

/** Textos e versões iguais aos da API (REQ-15). */
export const CONSENT_LABELS: Record<keyof Consents, string> = {
  marketing: 'Autorizo receber lembretes e novidades por WhatsApp e e-mail.',
  image: 'Autorizo o uso de fotos clínicas em redes sociais e portfólio.',
  research: 'Autorizo o uso dos meus dados em pesquisa ou estatística não anonimizada.',
};

/** 03 — Cadastro do paciente (REQ-11, REQ-14, REQ-15). */
export function PatientFormPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const navigate = useNavigate();
  const toast = useToast();
  const [form, setForm] = useState<Form>(EMPTY);
  const [loaded, setLoaded] = useState(!editing);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const originalCpf = useRef('');
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!id) return;
    api(`/patients/${id}`).then((p) => {
      originalCpf.current = p.cpf ?? '';
      setForm({
        ...EMPTY,
        ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v ?? ''])),
        address: { ...EMPTY.address, ...(p.address ?? {}) },
        guardian: { ...EMPTY.guardian, ...(p.guardian ?? {}) },
        consents: EMPTY.consents,
      } as Form);
      setLoaded(true);
    }).catch((err) => { setError(err); setLoaded(true); });
  }, [id]);

  // Aviso ao fechar a aba com alterações não salvas.
  useEffect(() => {
    if (!dirty) return;
    const onBefore = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [dirty]);

  const minor = useMemo(() => /^\d{4}-\d{2}-\d{2}$/.test(form.birthDate) && ageFrom(form.birthDate) < 18, [form.birthDate]);
  const set = (k: keyof Form, v: unknown) => { setDirty(true); setForm((f) => ({ ...f, [k]: v })); };
  const setAddr = (k: keyof Form['address'], v: string) => { setDirty(true); setForm((f) => ({ ...f, address: { ...f.address, [k]: v } })); };
  const setGuardian = (k: keyof Form['guardian'], v: string) => { setDirty(true); setForm((f) => ({ ...f, guardian: { ...f.guardian, [k]: v } })); };

  function clientErrors(): Record<string, string> {
    const e: Record<string, string> = {};
    // CPF é opcional; se informado (e alterado), precisa ter dígitos verificadores válidos.
    if (form.cpf && form.cpf !== originalCpf.current && !isValidCpf(form.cpf)) e.cpf = 'CPF inválido. Confira os números.';
    if (minor && form.guardian.cpf && !isValidCpf(form.guardian.cpf)) e['guardian.cpf'] = 'CPF do responsável inválido.';
    if (form.phone.replace(/\D/g, '').length < 10) e.phone = 'Informe o celular com DDD.';
    return e;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const local = clientErrors();
    setFieldErrors(local);
    if (Object.keys(local).length) {
      setError(new Error('Revise os campos destacados.'));
      topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    setBusy(true);
    const body = {
      ...form,
      email: form.email || null,
      guardian: minor ? form.guardian : null,
      consents: editing ? undefined : form.consents,
    };
    try {
      if (editing) {
        await put(`/patients/${id}`, body);
        setDirty(false);
        toast.show('Cadastro atualizado');
        navigate(`/pacientes/${id}`);
      } else {
        const r = await post<{ id: string }>('/patients', body);
        setDirty(false);
        toast.show('Paciente cadastrado');
        navigate(`/pacientes/${r.id}`);
      }
    } catch (err) {
      if (err instanceof ApiError && Array.isArray(err.details)) {
        setFieldErrors(Object.fromEntries((err.details as { field: string; message: string }[]).map((d) => [d.field, d.message])));
      }
      setError(err);
      topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } finally {
      setBusy(false);
    }
  }

  const fe = (k: string) => fieldErrors[k] ?? null;
  const cancelTo = editing ? `/pacientes/${id}` : '/pacientes';
  const saveButton = <Button type="submit" variant="primary" busy={busy} busyLabel="Salvando…">{editing ? 'Salvar alterações' : 'Cadastrar paciente'}</Button>;

  if (!loaded) return <Skeleton lines={10} />;

  return (
    <form onSubmit={submit} noValidate>
      <div ref={topRef} style={{ scrollMarginTop: 80 }} />
      <PageHead
        crumb={<><Link to="/pacientes">Pacientes</Link> <span aria-hidden="true">/</span> {editing ? 'Editar cadastro' : 'Novo paciente'}</>}
        title={editing ? 'Editar cadastro' : 'Novo paciente'}
        subtitle="Campos com * são obrigatórios. O restante pode ser completado depois."
        actions={<><Link className="btn" to={cancelTo}>Cancelar</Link>{saveButton}</>}
      />
      {error ? <div style={{ marginBottom: 16 }}><ErrorAlert error={error} /></div> : null}
      <div className="grid-2">
        <div className="stack">
          <Card title="Dados pessoais">
            <div className="form-grid">
              <Field className="col-8" label="Nome completo *" error={fe('fullName')}>
                <Input value={form.fullName} onChange={(e) => set('fullName', e.target.value)} required autoComplete="off" autoFocus={!editing} />
              </Field>
              <Field className="col-4" label="Nome social" hint="Como a pessoa prefere ser chamada.">
                <Input value={form.socialName} onChange={(e) => set('socialName', e.target.value)} />
              </Field>
              <Field className="col-4" label="Data de nascimento *" error={fe('birthDate')} hint={minor ? 'Menor de 18 anos: informe o responsável legal.' : undefined}>
                <Input type="date" value={form.birthDate} onChange={(e) => set('birthDate', e.target.value)} required max={new Date().toISOString().slice(0, 10)} />
              </Field>
              <Field className="col-4" label="CPF" error={fe('cpf')}>
                <Input value={form.cpf} inputMode="numeric" placeholder="000.000.000-00" onChange={(e) => set('cpf', maskCpfInput(e.target.value))} />
              </Field>
              <Field className="col-4" label="Sexo">
                <Select value={form.sex} onChange={(e) => set('sex', e.target.value)} options={[['', 'Selecione'], 'Feminino', 'Masculino', 'Outro', 'Prefere não informar']} />
              </Field>
              <Field className="col-6" label="Profissão">
                <Input value={form.profession} onChange={(e) => set('profession', e.target.value)} />
              </Field>
              <Field className="col-6" label="Estado civil">
                <Select value={form.maritalStatus} onChange={(e) => set('maritalStatus', e.target.value)} options={[['', 'Selecione'], 'Solteiro(a)', 'Casado(a)', 'Divorciado(a)', 'Viúvo(a)', 'União estável']} />
              </Field>
            </div>
          </Card>

          {minor && (
            <Card title="Responsável legal">
              <div className="form-grid">
                <div className="col-12 alert warning" role="note">
                  <span>Paciente menor de idade: o responsável confirma a anamnese, recebe a cópia e decide sobre os consentimentos (LGPD art. 14).</span>
                </div>
                <Field className="col-6" label="Nome do responsável *" error={fe('guardian.name') ?? fe('guardian')}>
                  <Input value={form.guardian.name} onChange={(e) => setGuardian('name', e.target.value)} required />
                </Field>
                <Field className="col-6" label="CPF do responsável *" error={fe('guardian.cpf')}>
                  <Input value={form.guardian.cpf} inputMode="numeric" placeholder="000.000.000-00" onChange={(e) => setGuardian('cpf', maskCpfInput(e.target.value))} required />
                </Field>
                <Field className="col-6" label="Parentesco *" error={fe('guardian.relationship')}>
                  <Select value={form.guardian.relationship} onChange={(e) => setGuardian('relationship', e.target.value)} required
                    options={[['', 'Selecione'], 'Mãe', 'Pai', 'Tutor(a) legal', 'Avó/Avô', 'Outro']} />
                </Field>
                <Field className="col-6" label="Contato do responsável *" error={fe('guardian.phone')}>
                  <Input value={form.guardian.phone} inputMode="tel" placeholder="(11) 90000-0000" onChange={(e) => setGuardian('phone', maskPhone(e.target.value))} required />
                </Field>
              </div>
            </Card>
          )}

          <Card title="Contato e endereço">
            <div className="form-grid">
              <Field className="col-6" label="Celular / WhatsApp *" error={fe('phone')}>
                <Input value={form.phone} inputMode="tel" placeholder="(11) 90000-0000" onChange={(e) => set('phone', maskPhone(e.target.value))} required />
              </Field>
              <Field className="col-6" label="E-mail" error={fe('email')}>
                <Input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} />
              </Field>
              <Field className="col-3" label="CEP"><Input value={form.address.cep} inputMode="numeric" onChange={(e) => setAddr('cep', maskCep(e.target.value))} /></Field>
              <Field className="col-6" label="Rua"><Input value={form.address.street} onChange={(e) => setAddr('street', e.target.value)} /></Field>
              <Field className="col-3" label="Número"><Input value={form.address.number} onChange={(e) => setAddr('number', e.target.value)} /></Field>
              <Field className="col-4" label="Complemento"><Input value={form.address.complement} onChange={(e) => setAddr('complement', e.target.value)} /></Field>
              <Field className="col-4" label="Bairro"><Input value={form.address.district} onChange={(e) => setAddr('district', e.target.value)} /></Field>
              <Field className="col-3" label="Cidade"><Input value={form.address.city} onChange={(e) => setAddr('city', e.target.value)} /></Field>
              <Field className="col-1" label="UF"><Input maxLength={2} value={form.address.state} onChange={(e) => setAddr('state', e.target.value.toUpperCase())} /></Field>
            </div>
          </Card>
        </div>

        <div className="stack">
          {!editing && (
            <Card title="Consentimentos opcionais">
              <p className="subtle">
                O prontuário não depende de consentimento (tutela da saúde, LGPD art. 11, II, f). Marque apenas o que
                {minor ? ' o responsável ' : ' o paciente '}autorizar.
              </p>
              {(Object.keys(CONSENT_LABELS) as (keyof Consents)[]).map((k) => (
                <label key={k} className="check">
                  <input type="checkbox" checked={form.consents[k]} onChange={(e) => set('consents', { ...form.consents, [k]: e.target.checked })} />
                  <span>{CONSENT_LABELS[k]}</span>
                </label>
              ))}
              <p className="subtle">Registramos data, versão do texto e quem coletou.</p>
            </Card>
          )}
          <Card title="Observações administrativas">
            <Field label="Observações" hint="Não registre informação clínica aqui; ela fica no prontuário.">
              <Textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} maxLength={2000} />
            </Field>
          </Card>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Link className="btn" to={cancelTo}>Cancelar</Link>
            {saveButton}
          </div>
        </div>
      </div>
    </form>
  );
}
