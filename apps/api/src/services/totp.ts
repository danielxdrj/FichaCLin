import { createHash, randomInt } from 'node:crypto';
import { authenticator } from 'otplib';

// REQ-24: segundo fator TOTP (RFC 6238), compatível com Google Authenticator, Authy etc.
// Janela de ±1 passo (30 s) para tolerar relógios levemente fora de hora.
authenticator.options = { window: 1 };

const STEP_SECONDS = 30;

export function newTotpSecret(): string {
  return authenticator.generateSecret();
}

export function totpUri(email: string, secret: string): string {
  return authenticator.keyuri(email, 'Fichaclin', secret);
}

/**
 * Valida o código e devolve o passo de tempo (contador de 30 s) que ele representa, ou null se inválido.
 * Quem chama grava o passo aceito e recusa passos iguais ou anteriores: o mesmo código não serve duas vezes.
 */
export function totpStep(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const delta = authenticator.checkDelta(code, secret);
  if (delta === null) return null;
  return Math.floor(now / 1000 / STEP_SECONDS) + delta;
}

export function verifyTotp(secret: string, code: string): boolean {
  return totpStep(secret, code) !== null;
}

export function currentTotp(secret: string): string {
  return authenticator.generate(secret);
}

// ---------------------------------------------------------------------------
// Códigos de recuperação: 10 códigos de uso único, mostrados uma vez; só o hash fica no banco.
// Alfabeto sem caracteres ambíguos (0/O, 1/I/L).
// ---------------------------------------------------------------------------
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const RECOVERY_CODE_COUNT = 10;

export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    let s = '';
    for (let i = 0; i < 10; i++) s += ALPHABET[randomInt(ALPHABET.length)];
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function recoveryCodeHash(userId: string, code: string): string {
  return createHash('sha256').update(`${userId}:${normalizeRecoveryCode(code)}`, 'utf8').digest('hex');
}
