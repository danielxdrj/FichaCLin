import { useState } from 'react';
import { Link, Navigate, NavLink, useNavigate, useParams } from 'react-router-dom';
import { ManagedClinic, useClinicApi } from '../../lib/managed';
import { useSession } from '../../lib/session';
import { useWorkspace, type WorkspaceClinic } from '../../components/WorkspaceLayout';
import { ExportAllButton } from '../../components/ExportAll';
import { Card, ConfirmDialog, EmptyState, ErrorAlert, PageHead, Section, Select, Toggle, useToast } from '../../components/ui';
import { SupportPage } from '../Support';
import { ClinicDataTab } from './ClinicData';
import { ClinicAutomationsTab } from './ClinicAutomations';
import { ClinicAuditTab } from './ClinicAudit';
import { useClinicCreation } from './NewClinic';

const TABS = [
  { key: 'dados', label: 'Dados e identidade' },
  { key: 'seguranca', label: 'Segurança' },
  { key: 'automacoes', label: 'Automações' },
  { key: 'suporte', label: 'Suporte' },
  { key: 'auditoria', label: 'Auditoria' },
  { key: 'exportar', label: 'Exportar dados' },
];

/** Workspace · Clínicas: abre a gestão da clínica (a primeira da conta; as outras, pelo seletor da página). */
export function WorkspaceClinicsIndex() {
  const { overview } = useWorkspace();
  const first = overview.clinics[0];
  if (first) return <Navigate to={`/workspace/unidades/${first.id}`} replace />;
  return (
    <>
      <PageHead title="Unidades" />
      <div className="list-plain">
        {overview.account.suspensionReason === 'plan_required' ? (
          <EmptyState title="A clínica ainda não foi cadastrada" action={<Link className="btn btn-primary" to="/workspace/plano">Escolher o plano</Link>}>
            Escolha o plano (teste grátis ou assinatura). Em seguida você cadastra a clínica, e a primeira unidade nasce com os dados dela.
          </EmptyState>
        ) : (
          <EmptyState title="A clínica ainda não tem unidade" action={<Link className="btn btn-primary" to="/workspace/unidades/nova">Cadastrar unidade</Link>}>
            Cadastre a primeira unidade da clínica com os dados dela.
          </EmptyState>
        )}
      </div>
    </>
  );
}

/**
 * Workspace · Clínica: a gestão de UMA clínica da conta, sem entrar nela — dados e identidade, segurança da
 * equipe, automações, suporte, auditoria e exportação. O atendimento (pacientes, agenda, prontuário) fica no Sistema.
 */
export function WorkspaceClinicPage() {
  const { clinicId, tab = 'dados' } = useParams();
  const { overview } = useWorkspace();
  const navigate = useNavigate();
  const { allowed: canAddClinic } = useClinicCreation();
  const clinic = overview.clinics.find((c) => c.id === clinicId);
  if (!clinic) return <Navigate to="/workspace/unidades" replace />;
  const current = TABS.some((t) => t.key === tab) ? tab : 'dados';
  const path = (id: string, key: string) => `/workspace/unidades/${id}${key === 'dados' ? '' : `/${key}`}`;

  return (
    <ManagedClinic clinicId={clinic.id}>
      <PageHead
        crumb={<><Link to="/workspace">Visão geral</Link> <span aria-hidden="true">/</span> Unidades</>}
        title={clinic.name}
        subtitle="A gestão desta unidade. O atendimento (pacientes, agenda e prontuário) fica no Sistema."
        actions={<>
          {overview.clinics.length > 1 && (
            <div style={{ width: 260 }}>
              <Select aria-label="Unidade da clínica" value={clinic.id} onChange={(e) => navigate(path(e.target.value, current))}
                options={overview.clinics.map((c) => [c.id, c.name] as [string, string])} />
            </div>
          )}
          {canAddClinic && <Link className="btn" to="/workspace/unidades/nova">Cadastrar unidade</Link>}
        </>}
      />
      <nav className="tabs" aria-label="Seções da unidade">
        {TABS.map((t) => (
          <NavLink key={t.key} to={path(clinic.id, t.key)} end={t.key === 'dados'}
            className={() => `tab ${current === t.key ? 'active' : ''}`} aria-current={current === t.key ? 'page' : undefined}>{t.label}</NavLink>
        ))}
      </nav>
      {/* A chave reinicia a aba ao trocar de clínica: nada de uma aparece na outra. */}
      <div key={clinic.id}>
        {current === 'dados' && <ClinicDataTab />}
        {current === 'seguranca' && <ClinicSecurityTab clinic={clinic} />}
        {current === 'automacoes' && <ClinicAutomationsTab />}
        {current === 'suporte' && <SupportPage />}
        {current === 'auditoria' && <ClinicAuditTab />}
        {current === 'exportar' && <ClinicExportTab clinic={clinic} />}
      </div>
    </ManagedClinic>
  );
}

/**
 * Política de segurança da clínica: exigir a verificação em duas etapas de toda a equipe (divergência documentada
 * em relação ao PDF, REQ-24). Só exige da equipe quem já usa a verificação na própria conta.
 */
function ClinicSecurityTab({ clinic }: { clinic: WorkspaceClinic }) {
  const { put } = useClinicApi();
  const { reload } = useWorkspace();
  const { me } = useSession();
  const toast = useToast();
  const [confirm, setConfirm] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const enabled = Boolean(me?.mfa.enabled);

  async function apply(requireMfa: boolean) {
    setBusy(true);
    setError(null);
    try {
      await put('/clinic/security', { requireMfa });
      await reload();
      toast.show(requireMfa ? 'A unidade agora exige a verificação' : 'A verificação deixou de ser obrigatória');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  return (
    <div className="grid-2">
      <Card title="Verificação em duas etapas da equipe">
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1 }}>
            <strong>Exigir de toda a equipe desta unidade</strong>
            <p className="subtle">
              Vale a partir da próxima entrada de cada pessoa; ninguém é desconectado agora. Quem ainda não ativou cadastra o
              aplicativo ao entrar. Recomendado antes de usar o Fichaclin com dados reais de pacientes.
            </p>
            {!enabled && !clinic.requireMfa && (
              <p className="subtle" style={{ color: 'var(--warning)' }}>
                Ative a verificação na sua conta antes de exigir da equipe, em <Link to="/workspace/conta/seguranca">Minha conta › Segurança</Link>.
              </p>
            )}
          </div>
          <Toggle label="Exigir verificação em duas etapas" checked={clinic.requireMfa} disabled={busy || (!enabled && !clinic.requireMfa)} onChange={(v) => setConfirm(v)} />
        </div>
        <div style={{ marginTop: 12 }}><ErrorAlert error={error} /></div>
      </Card>
      <div className="alert info" role="note">
        <span>Registros clínicos assinados sem a verificação ficam marcados como "assinatura simples"; com ela, como "simples com verificação em duas etapas".</span>
      </div>
      {confirm !== null && (
        <ConfirmDialog
          title={confirm ? 'Exigir de toda a equipe' : 'Deixar de exigir'}
          message={confirm
            ? 'Na próxima entrada, cada pessoa da equipe vai precisar do código do aplicativo. Quem não tem o aplicativo configurado faz o cadastro nessa hora.'
            : 'A verificação volta a ser opcional para cada pessoa. Quem já ativou continua usando.'}
          confirmLabel={confirm ? 'Exigir' : 'Deixar de exigir'}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => apply(confirm)}
        />
      )}
    </div>
  );
}

/** Os dados são da clínica: quem responde pela conta leva todos os prontuários quando quiser (REQ-32), mesmo sem atender. */
function ClinicExportTab({ clinic }: { clinic: WorkspaceClinic }) {
  const toast = useToast();
  return (
    <Section title="Exportar todos os dados"
      description="Os dados são da clínica. Você decide se continua no Fichaclin ou leva todos os prontuários com você; a exportação segue disponível mesmo com a conta em somente leitura.">
      <div className="panel panel-pad stack" style={{ gap: 10, maxWidth: 640 }}>
        <p className="muted">
          Um arquivo com os prontuários de todos os pacientes de {clinic.name}, ativos e inativos: planilha de índice, dados estruturados e versão para impressão.
        </p>
        <p className="subtle">O prontuário deve ser guardado por no mínimo 20 anos (Lei 13.787/2018), mesmo se você deixar de usar o sistema.</p>
        <div>
          <ExportAllButton scope="all" clinic={clinic.id} label="Exportar todos os pacientes"
            onDone={(n) => toast.show(`${n} ${n === 1 ? 'prontuário exportado' : 'prontuários exportados'}`)} />
        </div>
      </div>
    </Section>
  );
}
