import { Fragment, useEffect, useState } from 'react';
import { ACTION_LABEL, formatDateTime } from '../../lib/format';
import { describeAuditEvent } from '../../lib/audit-detail';
import { useClinicApi } from '../../lib/managed';
import { Icon } from '../../components/Icon';
import { Skeleton, EmptyState, ErrorAlert, Select, Status } from '../../components/ui';

/** Tipos de ação para o filtro: valor = prefixos de ação enviados à API (separados por vírgula). */
const ACTION_GROUPS: [string, string][] = [
  ['', 'Todas as ações'],
  ['patient.view,clinical.view,odontogram.view,anamnesis.view', 'Acessos ao prontuário'],
  ['patient.create,patient.update,patient.inactivate,patient.reactivate,consent.', 'Cadastro e consentimentos'],
  ['clinical.create,clinical.update,clinical.sign,clinical.addendum,anamnesis.create', 'Registros clínicos'],
  ['record.export', 'Exportações'],
  ['agenda.', 'Agenda'],
  ['membership.', 'Usuários e permissões'],
  ['clinic.,dpa.,anamnesis_template.,session.', 'Consultório e acesso'],
  ['support.', 'Suporte'],
  ['automation.', 'Automações'],
  ['attachment.', 'Radiografias'],
];

/**
 * Workspace · Clínica · Auditoria (REQ-33): quem acessou cada prontuário e o que mudou na clínica. Quem audita é o
 * Master da conta, que pode não atender: por isso o paciente aparece só pelo nome, sem abrir a ficha.
 */
export function ClinicAuditTab() {
  const { api } = useClinicApi();
  const [events, setEvents] = useState<any[] | null>(null);
  const [patients, setPatients] = useState<{ id: string; fullName: string }[]>([]);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [patientId, setPatientId] = useState('');
  const [userId, setUserId] = useState('');
  const [action, setAction] = useState('');
  const [chain, setChain] = useState<{ intact: boolean } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api('/audit/patients').then((r) => setPatients(r.patients)).catch(setError);
    api('/audit/users').then((r) => setUsers(r.users)).catch(setError);
    api('/audit/verify').then(setChain).catch(setError);
  }, [api]);

  useEffect(() => {
    const qs = new URLSearchParams({ limit: '200' });
    if (patientId) qs.set('patientId', patientId);
    if (userId) qs.set('userId', userId);
    if (action) qs.set('action', action);
    // Ignora respostas de filtros antigos que cheguem depois da atual.
    let current = true;
    setEvents(null);
    api(`/audit?${qs}`).then((r) => { if (current) setEvents(r.events); }).catch((err) => { if (current) setError(err); });
    return () => { current = false; };
  }, [api, patientId, userId, action]);

  const filtered = Boolean(patientId || userId || action);

  return (
    <>
      <div className="row wrap" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <p className="muted" style={{ maxWidth: '75ch' }}>
          Quem abriu, criou, alterou ou exportou cada prontuário, e o que mudou na clínica. Os registros não podem ser alterados nem apagados.
        </p>
        {chain && (chain.intact
          ? <Status tone="ok">Cadeia de integridade verificada</Status>
          : <Status tone="bad">Cadeia de integridade com divergência</Status>)}
      </div>
      <ErrorAlert error={error} />
      <div className="toolbar">
        <div style={{ width: 240 }}>
          <Select aria-label="Filtrar por paciente" value={patientId} onChange={(e) => setPatientId(e.target.value)}
            options={[['', 'Todos os pacientes'], ...patients.map((p) => [p.id, p.fullName] as [string, string])]} />
        </div>
        <div style={{ width: 220 }}>
          <Select aria-label="Filtrar por ação" value={action} onChange={(e) => setAction(e.target.value)} options={ACTION_GROUPS} />
        </div>
        <div style={{ width: 220 }}>
          <Select aria-label="Filtrar por usuário" value={userId} onChange={(e) => setUserId(e.target.value)}
            options={[['', 'Todos os usuários'], ...users.map((u) => [u.id, u.name] as [string, string])]} />
        </div>
        {filtered && (
          <button type="button" className="btn-link" onClick={() => { setUserId(''); setPatientId(''); setAction(''); }}>Limpar filtros</button>
        )}
      </div>
      {!events ? <Skeleton rows lines={6} /> : events.length === 0 ? (
        <div className="list-plain">
          <EmptyState title={filtered ? 'Nenhum evento com esses filtros' : 'Nenhum evento registrado'} />
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table audit-table" aria-label="Eventos de auditoria">
            <thead><tr><th>Data e hora</th><th>Usuário</th><th>Ação</th><th>Paciente</th></tr></thead>
            <tbody>
              {events.map((e) => {
                const isOpen = open === e.id;
                const detail = isOpen ? describeAuditEvent(e) : null;
                return (
                  <Fragment key={e.id}>
                    {/* A linha inteira abre o detalhe; o botão da 1ª coluna dá o mesmo acesso pelo teclado. */}
                    <tr className={`clickable${isOpen ? ' selected' : ''}`} onClick={() => setOpen(isOpen ? null : e.id)}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button type="button" className="row-toggle tnum" aria-expanded={isOpen} aria-controls={`audit-${e.id}`}
                          onClick={(ev) => { ev.stopPropagation(); setOpen(isOpen ? null : e.id); }}>
                          <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={14} />
                          {formatDateTime(e.createdAt)}
                        </button>
                      </td>
                      <td>
                        {e.userId && e.userId !== userId
                          ? <button type="button" className="btn-link" style={{ color: 'inherit', fontWeight: 400 }}
                              title={`Ver só as ações de ${e.userName}`} onClick={(ev) => { ev.stopPropagation(); setUserId(e.userId); }}>{e.userName}</button>
                          : (e.userName ?? 'Sistema')}
                      </td>
                      <td>{ACTION_LABEL[e.action] ?? e.action}</td>
                      <td>{e.patientId ? e.patientName : <span className="muted">—</span>}</td>
                    </tr>
                    {detail && (
                      <tr className="audit-detail-row">
                        <td colSpan={4} id={`audit-${e.id}`}>
                          <div className="audit-detail">
                            <p>{detail.sentence}</p>
                            <dl className="kv">
                              {detail.lines.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
                              <dt>Data e hora</dt><dd className="tnum">{formatDateTime(e.createdAt)}</dd>
                              <dt>Endereço IP</dt><dd className="tnum">{e.ip ?? '—'}</dd>
                              <dt>Registro</dt><dd className="tnum">nº {e.id} na cadeia de auditoria</dd>
                            </dl>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {events.length >= 200 && <p className="subtle" style={{ marginTop: 10 }}>Mostrando os 200 eventos mais recentes. Use os filtros para chegar a eventos mais antigos.</p>}
        </div>
      )}
    </>
  );
}
