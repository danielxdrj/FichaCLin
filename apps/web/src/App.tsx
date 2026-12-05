import { useRef } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useSession } from './lib/session';
import { lastArea, rememberAccount, rememberArea } from './lib/area';
import { planFromSearch } from './lib/plans';
import { Layout } from './components/Layout';
import { WorkspaceLayout } from './components/WorkspaceLayout';
import { SystemWithoutRole } from './components/SystemWithoutRole';
import { Button } from './components/ui';
import { LoginPage } from './pages/Login';
import { SignupPage } from './pages/Signup';
import { ForgotPasswordPage, ResetPasswordPage } from './pages/PasswordReset';
import { InvitePage } from './pages/Invite';
import { MfaPage } from './pages/Mfa';
import { TermsPage } from './pages/Terms';
import { ClinicPickerPage } from './pages/ClinicPicker';
import { DashboardPage } from './pages/Dashboard';
import { PatientsPage } from './pages/Patients';
import { PatientFormPage } from './pages/PatientForm';
import { PatientRecordPage } from './pages/PatientRecord';
import { ExportPage } from './pages/Export';
import { SettingsPage } from './pages/Settings';
import { SupportPage } from './pages/Support';
import { AgendaPage } from './pages/Agenda';
import { WorkspaceOverviewPage } from './pages/workspace/Overview';
import { WorkspacePeoplePage } from './pages/workspace/People';
import { WorkspaceMastersPage } from './pages/workspace/Masters';
import { WorkspaceAccountPage } from './pages/workspace/Account';
import { WorkspaceClinicPage, WorkspaceClinicsIndex } from './pages/workspace/Clinics';
import { WorkspacePlanPage } from './pages/workspace/Plan';
import { WorkspaceCheckoutPage } from './pages/workspace/Checkout';
import { WorkspaceNewClinicPage } from './pages/workspace/NewClinic';
import { WorkspaceClinicOnboardingPage } from './pages/workspace/ClinicOnboarding';
import { PreviewApp } from './pages/preview/Preview';
import { WorkspaceClinicProfilePage } from './pages/workspace/ClinicProfile';

/**
 * Endereços antigos da gestão do consultório (Configurações · Consultório, Automações e Plano; Auditoria).
 * Agora ficam na clínica, dentro do Workspace, só para Masters; os demais voltam ao início.
 */
/** /workspace/clinicas/... → /workspace/unidades/... (links e favoritos antigos). */
function OldUnitPath() {
  const { pathname, search } = useLocation();
  return <Navigate to={pathname.replace('/workspace/clinicas', '/workspace/unidades') + search} replace />;
}

function ManagementMoved({ tab }: { tab: string }) {
  const { me } = useSession();
  const cur = me?.current;
  return <Navigate to={cur?.master ? `/workspace/unidades/${cur.clinicId}/${tab}` : '/'} replace />;
}

/**
 * Sequência de entrada: login → 2FA (REQ-24) → aceite de Termos/Política (REQ-03) → área.
 * - Quem é Master de uma conta vai para o WORKSPACE (gestão). Se atende em alguma clínica, alterna com o
 *   SISTEMA pelo controle "Workspace | Sistema", e o navegador lembra onde estava por último.
 * - Quem não é Master vai para o Sistema: direto, com um consultório; pelo seletor (REQ-26), com vários.
 * O redirecionamento é só conveniência: quem garante o acesso é a API, em cada chamada.
 * Links recebidos por e-mail ou do suporte (convite, redefinição de senha) funcionam em qualquer ponto.
 */
export function App() {
  const { me, loading, error, refresh } = useSession();
  const { pathname, search } = useLocation();
  const inSystem = useRef(false);

  if (loading) {
    return <div className="full-loading" role="status"><span className="spinner" aria-hidden="true" /></div>;
  }
  if (error && !me) {
    return (
      <div className="picker">
        <div className="card card-body stack" style={{ maxWidth: 460 }}>
          <h1>Não foi possível abrir o Fichaclin</h1>
          <p className="muted">{error}</p>
          <Button variant="primary" onClick={() => refresh()}>Tentar de novo</Button>
        </div>
      </div>
    );
  }
  if (pathname === '/redefinir-senha') return <ResetPasswordPage />;

  if (!me) {
    return (
      <Routes>
        <Route path="/cadastro" element={<SignupPage />} />
        <Route path="/esqueci-senha" element={<ForgotPasswordPage />} />
        <Route path="/convite" element={<InvitePage />} />
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  if (me.mfa.required && !me.mfa.verified) return <MfaPage />;
  if (me.pendingLegal.length > 0) return <TermsPage />;
  if (pathname === '/convite') {
    return (
      <Routes>
        <Route path="/convite" element={<InvitePage />} />
      </Routes>
    );
  }
  const master = me.masterOf.length > 0;
  // Quem já está dentro e chega em /cadastro com um plano (botão do site, ou o fim do próprio cadastro com o plano
  // escolhido) vai para os planos no Workspace. Sem plano, a conta nova abre o Sistema em modo visualização.
  if (master && pathname === '/cadastro') {
    const pending = me.masterOf.find((a) => a.responsible && a.planPending);
    if (pending) rememberAccount(pending.accountId);
    if (planFromSearch(search)) {
      rememberArea('workspace');
      return <Navigate to={`/workspace/plano${search}`} replace />;
    }
    if (pending) return <Navigate to="/" replace />;
  }
  if (master && (pathname === '/workspace' || pathname.startsWith('/workspace/'))) {
    // Vindo do Sistema, o Workspace abre na conta do consultório em que a pessoa estava (quem administra mais
    // de uma conta não cai na gestão de outra ao seguir um atalho).
    if (inSystem.current && me.current?.master) rememberAccount(me.current.accountId);
    inSystem.current = false;
    return (
      <Routes>
        <Route path="/workspace" element={<WorkspaceLayout />}>
          <Route index element={<WorkspaceOverviewPage />} />
          <Route path="clinica" element={<WorkspaceClinicProfilePage />} />
          <Route path="clinica/cadastro" element={<WorkspaceClinicOnboardingPage />} />
          <Route path="unidades" element={<WorkspaceClinicsIndex />} />
          <Route path="unidades/nova" element={<WorkspaceNewClinicPage />} />
          <Route path="primeira-clinica" element={<Navigate to="/workspace/clinica" replace />} />
          <Route path="unidades/:clinicId/:tab?/:itemId?" element={<WorkspaceClinicPage />} />
          {/* Endereços antigos (antes de "clínicas" virarem "unidades"). */}
          <Route path="clinicas/*" element={<OldUnitPath />} />
          <Route path="pessoas" element={<WorkspacePeoplePage />} />
          <Route path="masters" element={<WorkspaceMastersPage />} />
          <Route path="plano" element={<WorkspacePlanPage />} />
          <Route path="plano/assinar" element={<WorkspaceCheckoutPage />} />
          <Route path="conta/:tab?" element={<WorkspaceAccountPage />} />
          <Route path="*" element={<Navigate to="/workspace" replace />} />
        </Route>
      </Routes>
    );
  }
  if (!me.current) {
    // Conta recém-criada (sem plano) de quem ainda não atende em nenhuma unidade: o Sistema abre em MODO
    // VISUALIZAÇÃO, com exemplos. Qualquer ação leva aos planos. É a entrada logo depois do cadastro.
    if (master && me.clinics.length === 0 && me.masterOf.some((a) => a.responsible && a.planPending) && lastArea() !== 'workspace') {
      return <PreviewApp />;
    }
    // Master entra pelo Workspace; volta direto ao Sistema só se estava nele por último e atende em alguma clínica.
    if (master && lastArea() !== 'sistema') return <Navigate to="/workspace" replace />;
    // Master que escolheu o Sistema sem atender em nenhuma unidade: a página explica como definir a função.
    if (master && me.clinics.length === 0) return pathname === '/' ? <SystemWithoutRole /> : <Navigate to="/" replace />;
    return <ClinicPickerPage />;
  }
  inSystem.current = true;
  const cur = me.current;

  return (
    <Routes>
      <Route path="/pacientes/:id/exportar" element={<ExportPage />} />
      <Route element={<Layout />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/pacientes" element={<PatientsPage />} />
        <Route path="/pacientes/novo" element={<PatientFormPage />} />
        <Route path="/pacientes/:id/editar" element={<PatientFormPage />} />
        <Route path="/pacientes/:id/:tab?" element={<PatientRecordPage />} />
        <Route path="/agenda" element={<AgendaPage />} />
        <Route path="/suporte" element={<SupportPage />} />
        <Route path="/suporte/:ticketId" element={<SupportPage />} />
        <Route path="/configuracoes/:tab?" element={<SettingsPage />} />
        {/* Endereços antigos e de entrada continuam funcionando */}
        <Route path="/auditoria" element={<ManagementMoved tab="auditoria" />} />
        <Route path="/configuracoes/consultorio" element={<ManagementMoved tab="dados" />} />
        <Route path="/configuracoes/automacoes" element={<ManagementMoved tab="automacoes" />} />
        <Route path="/configuracoes/plano" element={<Navigate to={cur.master ? '/workspace' : '/'} replace />} />
        <Route path="/usuarios" element={<Navigate to="/workspace/pessoas" replace />} />
        <Route path="/configuracoes/usuarios" element={<Navigate to="/workspace/pessoas" replace />} />
        <Route path="/modelo-anamnese" element={<Navigate to="/configuracoes/anamnese" replace />} />
        <Route path="/configuracoes/suporte" element={<Navigate to="/suporte" replace />} />
        <Route path="/cadastro" element={<Navigate to="/" replace />} />
        <Route path="/esqueci-senha" element={<Navigate to="/configuracoes/conta" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
