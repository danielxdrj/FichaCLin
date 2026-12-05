/**
 * Áreas do Fichaclin para quem é Master: o WORKSPACE (gestão da conta) e o SISTEMA (atendimento).
 * Aqui fica só a lembrança de conveniência, neste navegador, de onde a pessoa estava por último.
 * Não é controle de acesso: quem decide o que cada um pode é sempre a API.
 */
export type Area = 'workspace' | 'sistema';

const AREA_KEY = 'fichaclin-area';
const ACCOUNT_KEY = 'fichaclin-workspace-conta';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* preferência só nesta sessão */
  }
}

export function lastArea(): Area | null {
  const v = read(AREA_KEY);
  return v === 'workspace' || v === 'sistema' ? v : null;
}

export function rememberArea(area: Area) {
  write(AREA_KEY, area);
}

/** Conta aberta por último no workspace (para quem administra mais de uma). */
export function lastAccount(): string | null {
  return read(ACCOUNT_KEY);
}

export function rememberAccount(accountId: string) {
  write(ACCOUNT_KEY, accountId);
}

const FIRST_CLINIC_KEY = 'fichaclin-primeira-clinica-adiada';

/** A pessoa já viu (ou adiou) o cadastro da 1ª clínica desta conta: o Workspace não abre a tela sozinho de novo. */
export function firstClinicDeferred(clinicId: string): boolean {
  return (read(FIRST_CLINIC_KEY) ?? '').split(',').includes(clinicId);
}

export function deferFirstClinic(clinicId: string) {
  if (firstClinicDeferred(clinicId)) return;
  write(FIRST_CLINIC_KEY, [...(read(FIRST_CLINIC_KEY) ?? '').split(',').filter(Boolean), clinicId].slice(-20).join(','));
}
