import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { ageFrom, formatDate, formatDateTime, maskCpf } from '../lib/format';
import { useSession } from '../lib/session';
import { Icon } from '../components/Icon';
import { EmptyState, ErrorAlert, PageHead, Segmented, Skeleton, Status, useToast } from '../components/ui';
import { ExportAllButton, type ExportScope } from '../components/ExportAll';

interface Row {
  id: string; fullName: string; socialName: string | null; birthDate: string; phone: string; cpf: string | null;
  active: boolean; hasGuardian: boolean; lastVisit: string | null; nextAppointment: string | null;
}

/** 02 — Lista / busca de pacientes. A busca aceita nome civil ou social, CPF e telefone (com ou sem máscara). */
export function PatientsPage() {
  const { can, writable } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [status, setStatus] = useState<ExportScope>('active');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const toast = useToast();

  // A busca da barra superior chega pela URL (?q=).
  useEffect(() => setQ(params.get('q') ?? ''), [params]);

  useEffect(() => {
    const t = setTimeout(() => {
      api<{ patients: Row[]; hasMore: boolean }>(`/patients?status=${status}&q=${encodeURIComponent(q)}`)
        .then((r) => {
          setRows(r.patients);
          setHasMore(r.hasMore);
          setError(null);
        })
        .catch(setError);
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, status]);

  function onSearch(v: string) {
    setQ(v);
    setParams(v ? { q: v } : {}, { replace: true });
  }

  const canCreate = can('patients:write') && writable;
  const firstTime = rows?.length === 0 && !q && status === 'active';

  return (
    <>
      <PageHead
        title="Pacientes"
        subtitle={rows ? `${rows.length}${hasMore ? '+' : ''} ${status === 'inactive' ? 'inativos' : status === 'all' ? 'no total' : 'ativos'}${q ? ' encontrados' : ''}` : ' '}
        actions={<>
          {/* Exporta conforme o filtro de situação atual; dentro de cada paciente continua a exportação individual. */}
          {can('export') && can('clinical:read') && rows && rows.length > 0 && (
            <ExportAllButton scope={status}
              label={status === 'active' ? 'Exportar ativos' : status === 'inactive' ? 'Exportar inativos' : 'Exportar todos'}
              onDone={(n) => toast.show(`${n} ${n === 1 ? 'prontuário exportado' : 'prontuários exportados'}.`)} />
          )}
          {canCreate && (
            <Link className="btn btn-primary" to="/pacientes/novo"><Icon name="plus" size={16} /> Novo paciente</Link>
          )}
        </>}
      />
      <div className="toolbar">
        <label className="search">
          <Icon name="search" size={16} />
          <input className="input" type="search" aria-label="Buscar paciente" placeholder="Nome, nome social, CPF ou telefone"
            value={q} onChange={(e) => onSearch(e.target.value)} />
        </label>
        <Segmented label="Situação" value={status} onChange={setStatus}
          options={[['active', 'Ativos'], ['inactive', 'Inativos'], ['all', 'Todos']]} />
      </div>
      <ErrorAlert error={error} />
      {!rows ? (
        <Skeleton rows lines={6} />
      ) : firstTime ? (
        <div className="list-plain">
          <EmptyState title="Nenhum paciente cadastrado ainda"
            action={canCreate ? <Link className="btn btn-primary" to="/pacientes/novo"><Icon name="plus" size={16} /> Cadastrar o primeiro paciente</Link> : undefined}>
            O cadastro leva um minuto: nome, data de nascimento e celular. O restante pode ser completado depois.
          </EmptyState>
        </div>
      ) : rows.length === 0 ? (
        <div className="list-plain">
          <EmptyState title="Nenhum paciente encontrado">
            {q ? 'Confira a grafia ou busque pelo CPF ou telefone. A busca ignora acentos.' : 'Troque o filtro de situação para ver outros pacientes.'}
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table" aria-label="Pacientes">
              <thead>
                {/* Situação só aparece em "Todos": nos outros filtros todas as linhas teriam o mesmo valor. */}
                <tr><th>Paciente</th><th>Telefone</th><th>CPF</th><th>Última visita</th><th>Próxima consulta</th>{status === 'all' && <th>Situação</th>}</tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const age = ageFrom(p.birthDate);
                  return (
                    <tr key={p.id} className="clickable" onClick={() => navigate(`/pacientes/${p.id}`)}>
                      <td>
                        <Link to={`/pacientes/${p.id}`} className="primary" style={{ color: 'inherit' }} onClick={(e) => e.stopPropagation()}>
                          {p.socialName || p.fullName}
                        </Link>
                        <div className="subtle">
                          {age} anos{age < 18 && ', menor de idade'}{p.socialName && `. Nome civil: ${p.fullName}`}
                        </div>
                      </td>
                      <td className="tnum">{p.phone}</td>
                      <td className="muted tnum">{maskCpf(p.cpf)}</td>
                      <td className={p.lastVisit ? undefined : 'muted'}>{formatDate(p.lastVisit)}</td>
                      <td className={p.nextAppointment ? undefined : 'muted'}>{p.nextAppointment ? formatDateTime(p.nextAppointment) : '—'}</td>
                      {status === 'all' && <td>{p.active ? <Status tone="ok">Ativo</Status> : <Status tone="off">Inativo</Status>}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {hasMore && <p className="subtle" style={{ marginTop: 10 }}>Mostrando os 200 primeiros em ordem alfabética. Refine a busca para encontrar outros.</p>}
        </>
      )}
    </>
  );
}
