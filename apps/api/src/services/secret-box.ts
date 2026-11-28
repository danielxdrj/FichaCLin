import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config.js';

/**
 * Cifra segredos curtos guardados no banco (hoje: o segredo TOTP do 2FA) com AES-256-GCM.
 *
 * Chaves: TOTP_ENC_KEYS="id1:<32 bytes em base64>,id0:<...>". A PRIMEIRA é usada para cifrar; as demais
 * só para decifrar valores antigos (rotação: publique a nova chave na frente, mantenha a antiga até
 * todos os segredos serem regravados e então remova-a). As chaves nunca ficam no repositório nem no banco.
 *
 * Formato gravado: v1:<id-da-chave>:<iv>:<tag>:<texto cifrado> (base64url). O id do usuário entra como
 * dado autenticado (AAD): um segredo copiado para outra conta não decifra.
 *
 * Sem chave configurada fora de produção, o valor é gravado em texto claro (compatível com o banco atual).
 * Em produção a chave é obrigatória (a API não sobe sem ela — ver index.ts).
 */
const PREFIX = 'v1';

interface Key {
  id: string;
  key: Buffer;
}

function loadKeys(): Key[] {
  const raw = process.env.TOTP_ENC_KEYS?.trim();
  if (!raw) return [];
  return raw.split(',').map((part) => {
    const [id, b64] = part.trim().split(':');
    const key = Buffer.from(b64 ?? '', 'base64');
    if (!id || !/^[A-Za-z0-9_-]{1,32}$/.test(id) || key.length !== 32) {
      throw new Error('TOTP_ENC_KEYS inválida: use "id:<32 bytes em base64>" separados por vírgula.');
    }
    return { id, key };
  });
}

export function secretBoxConfigured(): boolean {
  return loadKeys().length > 0;
}

/** Problema de configuração que impede a API de subir em produção (null = ok). */
export function secretBoxProblem(): string | null {
  try {
    const keys = loadKeys();
    if (!keys.length && config.isProd) return 'TOTP_ENC_KEYS não definida (chave para cifrar o segredo do 2FA).';
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

export function isSealed(stored: string): boolean {
  return stored.startsWith(`${PREFIX}:`);
}

export function seal(plain: string, userId: string): string {
  const [active] = loadKeys();
  if (!active) {
    if (config.isProd) throw new Error('TOTP_ENC_KEYS não definida.');
    return plain;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', active.key, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, active.id, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join(':');
}

export function open(stored: string, userId: string): string {
  if (!isSealed(stored)) return stored; // valor antigo em texto claro
  const [, keyId, iv, tag, ct] = stored.split(':');
  const key = loadKeys().find((k) => k.id === keyId);
  if (!key) throw new Error(`Chave "${keyId}" do segredo do 2FA não está configurada (TOTP_ENC_KEYS).`);
  const decipher = createDecipheriv('aes-256-gcm', key.key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}

/** O valor precisa ser regravado com a chave ativa? (texto claro ou chave antiga) */
export function needsReseal(stored: string): boolean {
  const [active] = loadKeys();
  if (!active) return false;
  return !isSealed(stored) || stored.split(':')[1] !== active.id;
}
