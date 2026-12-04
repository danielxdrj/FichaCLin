import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { api, post } from '../lib/api';
import { ageFrom, formatDate, initials } from '../lib/format';
import { useSession } from '../lib/session';
import { Icon } from '../components/Icon';
import { Button, Card, ConfirmDialog, ErrorAlert, PageHead, Skeleton, Toggle, useToast } from '../components/ui';
import { CONSENT_LABELS } from './PatientForm';
import { consentDetail, consentStatus, type ConsentRecord } from '../lib/consent';
import { AnamnesisTab } from './record/AnamnesisTab';
import { OdontogramTab } from './record/OdontogramTab';
import { Model3DTab } from './record/Model3DTab';
import { HistoryTab } from './record/HistoryTab';

export interface Patient {
  id: string; fullName: string; socialName: string | null; birthDate: string; cpf: string | null; sex: string | null;
  profession: string | null; maritalStatus: string | null; phone: string; email: string | null; notes: string | null;
  address: Record<string, string>; active: boolean; isMinor: boolean;
  guardian: { name: string; cpf: string; relationship: string; phone: string } | null;
  consents: ConsentRecord[];
}

export function PatientRecordPage() {
  const { id, tab = 'resumo' } = useParams();
  const { can, writable, me } = useSession();
  const [patient, setPatient] = useState<Patient | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const readOnly = !writable;

  const load = useCallback(() => {
    api<Patient>(`/patients/${id}`).then((p) => { setPatient(p); setLoadError(null); }).catch(setLoadError);
  }, [id]);
  useEffect(load, [load]);

  if (loadError && !patient) {
    return (
      <>
        <PageHead crumb={<Link to="/pacientes">Pacientes</Link>} title="Paciente" />
        <ErrorAlert error={loadError} />
      </>
    );
  }
  if (!patient) return <Skeleton lines={8} />;

  const name = patient.socialName || patient.fullName;
  const clinical = can('clinical:read');
  const tabs: [string, string][] = [['resumo', 'Resumo']];
  if (clinical) tabs.push(['anamnese', 'Anamnese'], ['odontograma', 'Odontograma'], ['modelo-3d', 'Modelo 3D'], ['historico', 'Histórico e evolução']);
  const current = tabs.some(([k]) => k === tab) ? tab : 'resumo';

  return (
    <>
      <PageHead
        crumb={<><Link to="/pacientes">Pacientes</Link> <span aria-hidden="true">/</span> {name}</>}
        title={
          <span className="patient-head">
            <span className="avatar" aria-hidden="true">{initials(name)}</span>
            <span>
              <span className="row wrap" style={{ gap: 10 }}>
                {name}
                {!patient.active && <span className="tag">Inativo</span>}
                {patient.isMinor && <span className="tag warning">Menor de idade</span>}
              </span>
            </span>
          </span>
        }
        subtitle={<>
          {ageFrom(patient.birthDate)} anos, nascido(a) em {formatDate(patient.birthDate)}. Celular {patient.phone}.
          {patient.isMinor && patient.guardian && <> Responsável: {patient.guardian.name} ({patient.guardian.relationship}).</>}
        </>}
        actions={<>
          {can('export') && clinical && (
            <Link className="btn" to={`/pacientes/${id}/exportar`}><Icon name="download" size={16} /> Exportar prontuário</Link>
          )}
          {can('patients:write') && !readOnly && <Link className="btn" to={`/pacientes/${id}/editar`}><Icon name="edit" size={16} /> Editar cadastro</Link>}
        </>}
      />
      <nav className="tabs" aria-label="Seções do prontuário">
        {tabs.map(([key, label]) => (
          <NavLink key={key} to={`/pacientes/${id}/${key === 'resumo' ? '' : key}`} end className={() => `tab ${current === key ? 'active' : ''}`}
            aria-current={current === key ? 'page' : undefined}>
            {label}
          </NavLink>
        ))}
      </nav>
      {current === 'resumo' && <Summary patient={patient} reload={load} readOnly={readOnly} />}
      {current === 'anamnese' && <AnamnesisTab patient={patient} readOnly={readOnly} />}
      {current === 'odontograma' && <OdontogramTab patient={patient} readOnly={readOnly} />}
      {current === 'modelo-3d' && (me?.current?.features.includes('model3d')
        ? <Model3DTab patient={patient} readOnly={readOnly} />
        : (
          // Recurso do plano Max: a aba continua no lugar e explica por que está fechada.
          <Card title="Modelo 3D">
            <div className="alert info" role="note">
              <Icon name="info" size={16} />
              <span>O Modelo 3D da arcada faz parte do plano <strong>Max</strong>.{' '}
                {me?.current?.master ? <Link to="/workspace/plano">Ver os planos</Link> : 'Para usar, fale com quem administra a conta.'}</span>
            </div>
          </Card>
        ))}
      {current === 'historico' && <HistoryTab patient={patient} readOnly={readOnly} />}
    </>
  );
}

function Summary({ patient, reload, readOnly }: { patient: Patient; reload: () => void; readOnly: boolean }) {
  const { can } = useSession();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<{ purpose: keyof typeof CONSENT_LABELS; granted: boolean } | null>(null);
  const [confirmActive, setConfirmActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const a = patient.address ?? {};
  const canWrite = can('patients:write') && !readOnly;
  const grantor = patient.isMinor && patient.guardian ? `${patient.guardian.name} (responsável legal)` : `${patient.fullName} (paciente)`;

  async function saveConsent() {
    if (!pending) return;
    setBusy(true);
    try {
      await post(`/patients/${patient.id}/consents`, pending);
      toast.show(pending.granted ? 'Consentimento registrado' : 'Revogação registrada');
      setPending(null);
      reload();
    } catch (err) {
      setError(err);
      setPending(null);
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive() {
    setBusy(true);
    try {
      await post(`/patients/${patient.id}/${patient.active ? 'inactivate' : 'reactivate'}`);
      toast.show(patient.active ? 'Paciente inativado' : 'Paciente reativado');
      setConfirmActive(false);
      reload();
    } catch (err) {
      setError(err);
      setConfirmActive(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid-2">
      <div className="stack">
        <Card title="Dados pessoais">
          <dl className="kv">
            <dt>Nome completo</dt><dd>{patient.fullName}</dd>
            <dt>Nome social</dt><dd>{patient.socialName || '—'}</dd>
            <dt>CPF</dt><dd className="num">{patient.cpf || '—'}</dd>
            <dt>Sexo</dt><dd>{patient.sex || '—'}</dd>
            <dt>Profissão</dt><dd>{patient.profession || '—'}</dd>
            <dt>Estado civil</dt><dd>{patient.maritalStatus || '—'}</dd>
            <dt>E-mail</dt><dd>{patient.email || '—'}</dd>
            <dt>Endereço</dt><dd>{[a.street && `${a.street}${a.number ? `, ${a.number}` : ''}`, a.complement, a.district, a.city && `${a.city}${a.state ? `/${a.state}` : ''}`, a.cep].filter(Boolean).join(' – ') || '—'}</dd>
          </dl>
        </Card>
        {patient.guardian && (
          <Card title="Responsável legal">
            <dl className="kv">
              <dt>Nome</dt><dd>{patient.guardian.name}</dd>
              <dt>Parentesco</dt><dd>{patient.guardian.relationship}</dd>
              <dt>CPF</dt><dd className="num">{patient.guardian.cpf}</dd>
              <dt>Contato</dt><dd className="num">{patient.guardian.phone}</dd>
            </dl>
          </Card>
        )}
        {patient.notes && <Card title="Observações administrativas"><p style={{ whiteSpace: 'pre-wrap' }}>{patient.notes}</p></Card>}
      </div>
      <div className="stack">
        <Card title="Consentimentos">
          <p className="subtle" style={{ marginBottom: 6 }}>O atendimento não depende de consentimento. Cada mudança fica registrada com data e quem coletou.</p>
          <div className="stack" style={{ gap: 0 }}>
            {(Object.keys(CONSENT_LABELS) as (keyof typeof CONSENT_LABELS)[]).map((k) => {
              const c = patient.consents.find((x) => x.purpose === k);
              return (
                <div key={k} className="row" style={{ alignItems: 'flex-start', padding: '12px 0', borderBottom: '1px solid var(--neutral-border)' }}>
                  <div style={{ flex: 1 }}>
                    <div>{CONSENT_LABELS[k]}</div>
                    {c && <div className="subtle"><strong>{consentStatus(c)}</strong>. {consentDetail(c)}</div>}
                  </div>
                  {canWrite && (
                    <Toggle label={CONSENT_LABELS[k]} checked={Boolean(c?.granted)} onChange={(v) => setPending({ purpose: k, granted: v })} />
                  )}
                </div>
              );
            })}
          </div>
          <ErrorAlert error={error} />
        </Card>
        {canWrite && (
          <Card title="Situação do cadastro">
            <p className="subtle" style={{ marginBottom: 12 }}>
              Pacientes não são excluídos: o prontuário é guardado por no mínimo 20 anos (Lei 13.787/2018). Inativar tira o paciente das listas e da agenda.
            </p>
            <Button variant={patient.active ? 'danger' : 'default'} onClick={() => setConfirmActive(true)}>
              {patient.active ? 'Inativar paciente' : 'Reativar paciente'}
            </Button>
          </Card>
        )}
      </div>
      {pending && (
        <ConfirmDialog
          title={pending.granted ? 'Registrar consentimento' : 'Registrar revogação'}
          message={<>
            <p style={{ marginBottom: 8 }}><strong>{CONSENT_LABELS[pending.purpose]}</strong></p>
            <p>{pending.granted ? 'Confirme que a autorização foi dada por' : 'Confirme que a revogação foi pedida por'} {grantor}. O registro fica no histórico do paciente.</p>
          </>}
          confirmLabel={pending.granted ? 'Registrar consentimento' : 'Registrar revogação'}
          busy={busy}
          onConfirm={saveConsent}
          onCancel={() => setPending(null)}
        />
      )}
      {confirmActive && (
        <ConfirmDialog
          title={patient.active ? 'Inativar paciente' : 'Reativar paciente'}
          message={patient.active
            ? 'O prontuário continua guardado e pode ser consultado e exportado. Pacientes inativos não recebem novos registros clínicos nem agendamentos até serem reativados.'
            : 'O paciente volta para a lista de ativos e pode receber novos registros e agendamentos.'}
          confirmLabel={patient.active ? 'Inativar' : 'Reativar'}
          danger={patient.active}
          busy={busy}
          onConfirm={toggleActive}
          onCancel={() => setConfirmActive(false)}
        />
      )}
    </div>
  );
}
