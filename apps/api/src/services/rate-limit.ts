import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../http/errors.js';

/**
 * Limite de requisições em memória (janela fixa por chave), sem serviço externo.
 *
 * Adequado para a arquitetura atual (uma instância da API na VPS). Com várias réplicas cada uma
 * conta separadamente; o próximo passo seria guardar os contadores no Postgres, não adicionar Redis.
 *
 * RATE_LIMIT_SCALE multiplica todos os limites (os testes usam um valor alto; 0 desliga).
 */
export interface Rule {
  name: string;
  limit: number;
  windowMs: number;
}

const MIN = 60_000;

export const RULES = {
  /** Proteção geral contra rajadas por IP (uma clínica inteira costuma sair pelo mesmo IP). */
  global: { name: 'global', limit: 3000, windowMs: 5 * MIN },
  loginIp: { name: 'login-ip', limit: 30, windowMs: 15 * MIN },
  loginAccount: { name: 'login-conta', limit: 15, windowMs: 15 * MIN },
  signupIp: { name: 'cadastro-ip', limit: 10, windowMs: 60 * MIN },
  mfa: { name: '2fa', limit: 10, windowMs: 15 * MIN },
  passwordForgotIp: { name: 'senha-esqueci-ip', limit: 10, windowMs: 60 * MIN },
  passwordForgotAccount: { name: 'senha-esqueci-conta', limit: 3, windowMs: 60 * MIN },
  passwordChange: { name: 'senha-troca', limit: 10, windowMs: 15 * MIN },
  // Tentativas de cartão (assinar ou trocar): freia quem testa cartões em sequência.
  cardAttempt: { name: 'cartao', limit: 10, windowMs: 15 * MIN },
  /** Uso de tokens enviados por link (redefinição de senha e convites). */
  tokenIp: { name: 'token-ip', limit: 30, windowMs: 60 * MIN },
  exportBulk: { name: 'exportacao-lote', limit: 5, windowMs: 10 * MIN },
  exportOne: { name: 'exportacao', limit: 60, windowMs: 10 * MIN },
  auditVerify: { name: 'auditoria-verificacao', limit: 20, windowMs: 10 * MIN },
  upload: { name: 'upload', limit: 20, windowMs: 10 * MIN },
  /** Leitura de radiografia por IA: cada chamada tem custo; o limite evita disparos repetidos. */
  aiReading: { name: 'leitura-ia', limit: 20, windowMs: 60 * MIN },
  /** "Fale conosco" do site: público e sem sessão, por isso o limite por IP é baixo. */
  siteContactIp: { name: 'contato-site-ip', limit: 5, windowMs: 60 * MIN },
} satisfies Record<string, Rule>;

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

function sweep(now: number) {
  if (now - lastSweep < MIN && buckets.size < 50_000) return;
  lastSweep = now;
  for (const [key, b] of buckets) if (b.resetAt <= now) buckets.delete(key);
}

function scale(): number {
  const v = Number(process.env.RATE_LIMIT_SCALE ?? 1);
  return Number.isFinite(v) && v >= 0 ? v : 1;
}

/** Conta uma ocorrência. Devolve quantos segundos esperar se o limite estourou (0 = liberado). */
export function hit(rule: Rule, key: string, now = Date.now()): number {
  const s = scale();
  if (s === 0) return 0;
  sweep(now);
  const id = `${rule.name}|${key}`;
  let b = buckets.get(id);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + rule.windowMs };
    buckets.set(id, b);
  }
  b.count += 1;
  return b.count > Math.ceil(rule.limit * s) ? Math.max(1, Math.ceil((b.resetAt - now) / 1000)) : 0;
}

/** Aplica a regra; estourou, responde 429 com Retry-After. */
export function enforce(rule: Rule, key: string, reply: FastifyReply): void {
  const wait = hit(rule, key);
  if (wait > 0) {
    reply.header('retry-after', String(wait));
    const minutes = Math.ceil(wait / 60);
    throw new HttpError(429, 'RATE_LIMITED', `Muitas tentativas em pouco tempo. Tente novamente em ${minutes} min.`);
  }
}

/** preHandler para rotas. `key` devolve a chave a contar (null/undefined = não conta). */
export function rateLimit(rule: Rule, key: (req: FastifyRequest) => string | null | undefined) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const k = key(req);
    if (k) enforce(rule, k, reply);
  };
}

/** Só para testes. */
export function resetRateLimits(): void {
  buckets.clear();
}
