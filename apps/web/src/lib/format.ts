export function initials(name: string): string {
  return name
    .replace(/^(Dra?\.)\s+/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = iso.length === 10 ? new Date(iso + 'T12:00:00') : new Date(iso);
  return d.toLocaleDateString('pt-BR');
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export function ageFrom(birthDate: string): number {
  const [y, m, d] = birthDate.split('-').map(Number);
  const now = new Date();
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age -= 1;
  return age;
}

/** Mostra só o final do CPF na listagem (minimização de exposição). */
export function maskCpf(cpf: string | null | undefined): string {
  if (!cpf) return '—';
  const digits = cpf.replace(/\D/g, '');
  return digits.length >= 2 ? `•••.•••.•••-${digits.slice(-2)}` : '—';
}

/**
 * Função no consultório (identificadores da API: domain/permissions.ts). Quem administra a conta é "Master",
 * um nível da conta, independente da função.
 */
export const ROLE_LABEL: Record<string, string> = { dentist: 'Dentista', reception: 'Recepção' };

/** Rótulo da função, incluindo o papel antigo "proprietário" que ainda aparece em registros da auditoria. */
export function roleLabel(role: string | null | undefined): string {
  if (!role) return 'Sem função';
  return ROLE_LABEL[role] ?? (role === 'owner' ? 'Proprietário(a)' : role);
}

/** Planos da conta (mesmas chaves da API: domain/entitlements.ts). */
export const PLAN_LABEL: Record<string, string> = { simples: 'Simples', max: 'Max' };

/** Justificativas de cancelamento (mesmas chaves da API: routes/agenda.ts, CANCEL_REASONS). */
export const CANCEL_REASON_LABEL: Record<string, string> = {
  desmarcou: 'Paciente desmarcou',
  reagendamento: 'Reagendamento',
  falta: 'Falta do paciente',
  profissional: 'Profissional indisponível',
  imprevisto: 'Imprevisto no consultório',
  outro: 'Outro',
};

export const ACTION_LABEL: Record<string, string> = {
  'patient.view': 'Abriu o cadastro',
  'patient.create': 'Cadastrou paciente',
  'patient.update': 'Alterou cadastro',
  'patient.inactivate': 'Inativou paciente',
  'patient.reactivate': 'Reativou paciente',
  'consent.change': 'Alterou consentimento',
  'clinical.view': 'Abriu o histórico clínico',
  'clinical.create': 'Criou registro clínico',
  'clinical.update': 'Editou rascunho',
  'clinical.sign': 'Assinou registro',
  'clinical.addendum': 'Adicionou adendo',
  'odontogram.view': 'Abriu o odontograma',
  'anamnesis.view': 'Abriu a anamnese',
  'anamnesis.create': 'Registrou anamnese',
  'anamnesis_template.create': 'Publicou modelo de anamnese',
  'record.export': 'Exportou o prontuário',
  'record.export_bulk': 'Exportou prontuários em lote',
  'membership.create': 'Adicionou usuário',
  'membership.granted': 'Liberou acesso a esta unidade',
  'membership.role_changed': 'Alterou função',
  'membership.permissions_changed': 'Alterou permissões',
  'membership.active_changed': 'Ativou/desativou usuário',
  'clinic.update': 'Alterou dados da unidade',
  'dpa.accept': 'Aceitou o DPA',
  'support.grant': 'Autorizou acesso do suporte',
  'support.revoke': 'Revogou acesso do suporte',
  'session.enter_clinic': 'Entrou na unidade',
  'clinic.signup': 'Criou a conta da clínica',
  'clinic.require_mfa': 'Alterou exigência de 2FA',
  'support.ticket_create': 'Abriu chamado de suporte',
  'support.ticket_comment': 'Comentou em chamado de suporte',
  'support.ticket_close': 'Encerrou chamado de suporte',
  'support.grant_expired': 'Autorização do suporte expirou',
  'agenda.create': 'Criou compromisso na agenda',
  'agenda.update': 'Alterou compromisso na agenda',
  'agenda.status': 'Alterou situação de compromisso',
  'invitation.create': 'Convidou pessoa para a equipe',
  'invitation.accept': 'Aceitou convite e entrou na equipe',
  'invitation.revoke': 'Cancelou convite',
  'membership.cli': 'Vínculo criado pela operação do Fichaclin',
  'clinic.created': 'Criou a unidade na clínica',
  'account.plan_chosen': 'Escolheu o plano da conta',
  'account.plan_changed': 'Mudou o plano da conta',
  'account.subscription_requested': 'Pediu a assinatura',
  'account.subscription_activated': 'Assinatura ativada',
  'account.payment_method_changed': 'Cadastrou o cartão da assinatura',
  'account.billing_profile_updated': 'Alterou os dados de cobrança',
  'account.suspended_nonpayment': 'Conta suspensa por falta de pagamento',
  'account.reactivated': 'Conta reativada após o pagamento',
  'account.cancel_requested': 'Pediu o cancelamento da assinatura',
  'account.cancel_undone': 'Desistiu de cancelar a assinatura',
  'account.subscription_canceled': 'Assinatura encerrada',
  'account.master_added': 'Tornou uma pessoa Master da conta',
  'account.master_removed': 'Tirou a condição de Master',
  'account.master_cli': 'Master definido pela operação do Fichaclin',
  'account.owner_transferred': 'Transferiu a responsabilidade pela assinatura',
  'account.owner_transferred_cli': 'Responsável pela assinatura trocado pelo suporte',
  'clinic.branding': 'Alterou a cor da unidade',
  'clinic.logo': 'Enviou logotipo da unidade',
  'clinic.logo_removed': 'Removeu o logotipo',
  'clinic.onboarding': 'Alterou os primeiros passos',
  'clinic.trial_expired': 'Período de teste encerrado',
  'automation.toggle': 'Ativou/desativou automação',
  'attachment.upload': 'Anexou radiografia',
  'attachment.view': 'Abriu radiografia',
  'attachment.remove': 'Retirou radiografia da ficha',
  'radiograph.read': 'Pediu leitura de radiografia por IA',
  'radiograph.reading.view': 'Abriu leituras de radiografia por IA',
  'radiograph.review': 'Revisou leitura de radiografia por IA',
};

/** Eventos de segurança da própria conta (Configurações · Minha conta). */
export const SECURITY_EVENT_LABEL: Record<string, string> = {
  'login.success': 'Entrou no sistema',
  'login.failed': 'Senha incorreta',
  'login.locked': 'Conta bloqueada por tentativas',
  logout: 'Saiu do sistema',
  'mfa.enabled': 'Ativou a verificação em duas etapas',
  'mfa.disabled': 'Desativou a verificação em duas etapas',
  'mfa.verified': 'Confirmou o código do autenticador',
  'mfa.failed': 'Código do autenticador incorreto',
  'mfa.locked': 'Conta bloqueada por códigos incorretos',
  'mfa.recovery_used': 'Entrou com código de recuperação',
  'mfa.recovery_failed': 'Código de recuperação incorreto',
  'mfa.recovery_regenerated': 'Gerou novos códigos de recuperação',
  'mfa.devices_revoked': 'Esqueceu os dispositivos lembrados',
  'password.changed': 'Trocou a senha',
  'password.change_failed': 'Senha atual incorreta na troca',
  'password.reset': 'Redefiniu a senha por link',
  'password.reset_requested': 'Pediu link de redefinição',
  'password.reset_link_support': 'Suporte gerou link de redefinição',
  'profile.updated': 'Alterou nome ou CRO',
  'sessions.revoked': 'Encerrou as outras sessões',
  'account.created': 'Criou a conta',
  'account.master_granted': 'Passou a ser Master de uma conta',
  'account.master_revoked': 'Deixou de ser Master de uma conta',
  'account.transferred_in': 'Passou a responder pela assinatura de uma conta',
  'account.transferred_out': 'Deixou de responder pela assinatura de uma conta',
  'account.transfer_denied': 'Senha incorreta ao transferir a assinatura',
  'account.cancel_denied': 'Senha incorreta ao cancelar a assinatura',
  'invitation.accepted': 'Aceitou convite para a unidade',
};

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/** "Hoje", "Amanhã" ou a data com dia da semana. */
export function formatDayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (key(d) === key(today)) return 'Hoje';
  if (key(d) === key(tomorrow)) return 'Amanhã';
  return d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
}
