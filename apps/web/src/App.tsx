import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useSession } from './lib/session';
import { Layout } from './components/Layout';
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
import { AuditPage } from './pages/Audit';

/**
 * Sequência de entrada: login → 2FA (REQ-24) → aceite de Termos/Política (REQ-03)
 * → seletor de consultório (REQ-26) → aplicação.
 * Links recebidos por e-mail ou do suporte (convite, redefinição de senha) funcionam em qualquer ponto.
 */
export function App() {
  const { me, loading, error, refresh } = useSession();
  const { pathname } = useLocation();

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
  if (!me.current) return <ClinicPickerPage />;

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
        <Route path="/auditoria" element={<AuditPage />} />
        <Route path="/configuracoes/:tab?" element={<SettingsPage />} />
        {/* Endereços antigos e de entrada continuam funcionando */}
        <Route path="/usuarios" element={<Navigate to="/configuracoes/usuarios" replace />} />
        <Route path="/modelo-anamnese" element={<Navigate to="/configuracoes/anamnese" replace />} />
        <Route path="/configuracoes/suporte" element={<Navigate to="/suporte" replace />} />
        <Route path="/cadastro" element={<Navigate to="/" replace />} />
        <Route path="/esqueci-senha" element={<Navigate to="/configuracoes/conta" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
