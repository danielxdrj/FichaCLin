/**
 * REQ-22: quem pode o quê.
 *
 * São duas coisas independentes, que se somam:
 *  - NÍVEL NA CONTA: Master ou não. O Master administra a conta no workspace (pessoas, acessos, dados das
 *    clínicas, automações, auditoria). Ser Master dá poder de GESTÃO, não de atendimento.
 *  - FUNÇÃO NO CONSULTÓRIO: dentista, recepção ou nenhuma. Dá o acesso de ATENDIMENTO naquele consultório
 *    (recepção sem dados clínicos por padrão). O Master ajusta as permissões por pessoa e por consultório;
 *    toda alteração é auditada (`membership.permissions_changed`).
 *
 * Uma dentista que contratou o sistema é Master E dentista: gerencia a conta e atende.
 */
export const PERMISSIONS = [
  'patients:read',
  'patients:write',
  'clinical:read',
  'clinical:write',
  'anamnesis:template',
  'export',
  'users:manage',
  'clinic:manage',
  'audit:read',
  'support:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type Role = 'dentist' | 'reception';
export const ROLES = ['dentist', 'reception'] as const;

export const ROLE_DEFAULTS: Record<Role, readonly Permission[]> = {
  dentist: ['patients:read', 'patients:write', 'clinical:read', 'clinical:write', 'anamnesis:template', 'export'],
  reception: ['patients:read', 'patients:write'],
};

/** Permissões de gestão: vêm só de ser Master da conta. Nunca são concedidas por função no consultório. */
export const MASTER_ONLY: readonly Permission[] = ['users:manage', 'clinic:manage', 'audit:read', 'support:manage'];

/**
 * O que o Master pode em qualquer clínica da conta, mesmo sem atender nela: a gestão e a exportação dos dados
 * (quem responde pela conta sempre pode levar os dados — REQ-32). Dados clínicos de pacientes dependem da função.
 */
export const MASTER_PERMISSIONS: readonly Permission[] = [...MASTER_ONLY, 'export'];

/** Permissões que a função no consultório pode dar (o que o Master marca para cada pessoa). */
export const GRANTABLE: readonly Permission[] = PERMISSIONS.filter((p) => !MASTER_ONLY.includes(p));

export function effectivePermissions(role: Role | null, custom: string[] | null | undefined, master = false): Permission[] {
  const fromRole: Permission[] = !role
    ? []
    : custom
      ? custom.filter((p): p is Permission => (GRANTABLE as readonly string[]).includes(p))
      : [...ROLE_DEFAULTS[role]];
  if (!master) return fromRole;
  return PERMISSIONS.filter((p) => fromRole.includes(p) || MASTER_PERMISSIONS.includes(p));
}

export function can(perms: readonly Permission[], needed: Permission): boolean {
  return perms.includes(needed);
}

/**
 * REQ-24 — DIVERGÊNCIA DOCUMENTADA (decisão de produto, 16/11/2026):
 * o PDF recomenda 2FA obrigatório para dono e dentista; o Fichaclin torna o 2FA opcional.
 * É exigido quando o próprio usuário ativou, ou quando algum consultório ao qual ele
 * está vinculado (ou que administra como Master) exige 2FA de todos os usuários (configuração do controlador).
 */
export function requiresMfa(opts: { userEnabled: boolean; clinicRequires: boolean }): boolean {
  return opts.userEnabled || opts.clinicRequires;
}
