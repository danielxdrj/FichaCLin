import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { CardDetails, ChargeInput, ChargeResult, ConfirmResult, PaymentGateway, VerifyResult, WebhookEvent } from './gateway.js';

/**
 * Provedor SIMULADO, para desenvolvimento, testes e demonstração. NUNCA roda em produção (services/payments).
 *
 * O "tokenizador" simulado da tela (apps/web/src/lib/payments.ts) faz o papel do SDK do provedor: lê o cartão no
 * navegador e entrega à API só um token `sim_…` com a bandeira, o final, a validade e o comportamento do cartão de
 * teste. O número do cartão não sai do navegador.
 *
 * Cartões de teste (qualquer nome, validade futura e CVV):
 * - 4111 1111 1111 1111 (Visa) e 5555 5555 5555 4444 (Mastercard): aprovados;
 * - 4000 0000 0000 3220: o banco pede autenticação (3DS) antes de aprovar;
 * - 4000 0000 0000 0002: recusado na verificação;
 * - 4000 0000 0000 0341: verificado, mas as cobranças são recusadas (para ver a régua de novas tentativas).
 * Qualquer outro número válido é aprovado.
 */
export const SIMULATED_TEST_CARDS = [
  { number: '4111 1111 1111 1111', brand: 'visa', scenario: 'approve', label: 'Aprovado' },
  { number: '5555 5555 5555 4444', brand: 'mastercard', scenario: 'approve', label: 'Aprovado' },
  { number: '4000 0000 0000 3220', brand: 'visa', scenario: 'challenge', label: 'Pede autenticação do banco (3DS)' },
  { number: '4000 0000 0000 0002', brand: 'visa', scenario: 'decline', label: 'Recusado na verificação' },
  { number: '4000 0000 0000 0341', brand: 'visa', scenario: 'charge_fail', label: 'Verificado, mas a cobrança é recusada' },
] as const;

const SCENARIOS = new Set(['approve', 'challenge', 'decline', 'charge_fail']);
const BRANDS = new Set(['visa', 'mastercard', 'amex', 'elo', 'hipercard', 'diners', 'discover', 'jcb', 'outra']);

interface TokenData { b: string; l: string; m: number; y: number; s: string }

function decodeToken(token: string): TokenData | null {
  if (!token.startsWith('sim_')) return null;
  try {
    const d = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString('utf8')) as Partial<TokenData>;
    if (typeof d.b !== 'string' || !BRANDS.has(d.b)) return null;
    if (typeof d.l !== 'string' || !/^\d{4}$/.test(d.l)) return null;
    if (!Number.isInteger(d.m) || d.m! < 1 || d.m! > 12 || !Number.isInteger(d.y) || d.y! < 2000 || d.y! > 2100) return null;
    if (typeof d.s !== 'string' || !SCENARIOS.has(d.s)) return null;
    return d as TokenData;
  } catch {
    return null;
  }
}

/** Assinatura dos avisos do simulado: `t=<segundos>,v1=<hex HMAC-SHA256 de "t.corpo">`. */
export function signSimulatedWebhook(body: string, secret: string, at = Math.floor(Date.now() / 1000)): string {
  const v1 = createHmac('sha256', secret).update(`${at}.${body}`).digest('hex');
  return `t=${at},v1=${v1}`;
}

const TOLERANCE_SECONDS = 300;

export class SimulatedGateway implements PaymentGateway {
  readonly name = 'simulated';
  /** Cobranças já feitas por chave de idempotência (só nesta execução). */
  private charges = new Map<string, ChargeResult>();
  private challenges = new Map<string, true>();

  constructor(private readonly webhookSecret: string) {}

  publicConfig() {
    return { provider: this.name, testCards: SIMULATED_TEST_CARDS.map(({ number, brand, label }) => ({ number, brand, label })) };
  }

  async verifyCard(card: { token: string; holderName: string }): Promise<VerifyResult> {
    const d = decodeToken(card.token);
    if (!d) return { status: 'declined', reason: 'Cartão inválido. Confira os dados e tente de novo.' };
    const now = new Date();
    if (d.y < now.getFullYear() || (d.y === now.getFullYear() && d.m < now.getMonth() + 1)) {
      return { status: 'declined', reason: 'Cartão vencido.' };
    }
    if (d.s === 'decline') return { status: 'declined', reason: 'Cartão recusado pelo banco emissor.' };
    const details: CardDetails = { providerRef: `simcard_${d.s}_${randomUUID()}`, brand: d.b, last4: d.l, expMonth: d.m, expYear: d.y };
    if (d.s === 'challenge') {
      const challengeRef = `sim3ds_${randomUUID()}`;
      this.challenges.set(challengeRef, true);
      return {
        status: 'requires_action', card: details, challengeRef,
        challenge: { kind: 'simulated', message: 'O banco pede a confirmação desta compra (simulação de 3DS).' },
      };
    }
    return { status: 'verified', card: details };
  }

  async confirmChallenge(challengeRef: string, payload: Record<string, unknown>): Promise<ConfirmResult> {
    // O desafio pode ter sido criado por outra execução da API: o simulado aceita qualquer referência sua.
    if (!challengeRef.startsWith('sim3ds_')) return { status: 'declined', reason: 'Autenticação não encontrada.' };
    this.challenges.delete(challengeRef);
    return payload.approved === true ? { status: 'verified' } : { status: 'declined', reason: 'A autenticação no banco não foi concluída.' };
  }

  async charge(input: ChargeInput): Promise<ChargeResult> {
    const done = this.charges.get(input.idempotencyKey);
    if (done) return done;
    const result: ChargeResult = input.providerRef.startsWith('simcard_charge_fail_')
      ? { status: 'failed', chargeRef: `simch_${randomUUID()}`, reason: 'Cobrança recusada pelo banco emissor (simulação).' }
      : input.providerRef.startsWith('simcard_')
        ? { status: 'paid', chargeRef: `simch_${randomUUID()}` }
        : { status: 'failed', chargeRef: null, reason: 'Cartão desconhecido no provedor.' };
    this.charges.set(input.idempotencyKey, result);
    return result;
  }

  parseWebhook(rawBody: string, headers: Record<string, string | string[] | undefined>): WebhookEvent | null {
    const header = headers['x-fichaclin-signature'];
    const value = Array.isArray(header) ? header[0] : header;
    const parts = Object.fromEntries((value ?? '').split(',').map((p) => p.split('=') as [string, string]));
    const at = Number(parts.t);
    if (!this.webhookSecret || !Number.isInteger(at) || !parts.v1 || Math.abs(Date.now() / 1000 - at) > TOLERANCE_SECONDS) return null;
    const expected = Buffer.from(signSimulatedWebhook(rawBody, this.webhookSecret, at).split('v1=')[1], 'hex');
    const given = Buffer.from(parts.v1, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let body: { id?: unknown; type?: unknown; data?: Record<string, unknown> };
    try {
      body = JSON.parse(rawBody);
    } catch {
      return null;
    }
    if (typeof body.id !== 'string' || typeof body.type !== 'string') return null;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    return { id: body.id, type: body.type, invoiceId: str(body.data?.invoiceId), chargeRef: str(body.data?.chargeRef), reason: str(body.data?.reason) };
  }
}
