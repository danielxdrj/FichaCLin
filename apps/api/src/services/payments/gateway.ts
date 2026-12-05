/**
 * Interface ÚNICA com o provedor de pagamento (cartão de crédito). A API só fala com esta interface; integrar um
 * provedor real é escrever outra implementação (adaptador) e escolhê-la em PAYMENT_PROVIDER.
 *
 * Regras que todo adaptador segue:
 * - O NÚMERO DO CARTÃO NUNCA PASSA PELA API. O navegador entrega o cartão ao provedor (SDK/tokenizador dele) e a
 *   API recebe só o token. Do cartão, guardamos o identificador no provedor, a bandeira, o final e a validade.
 * - Verificação do cartão: autorização de valor zero e, quando o banco pede, autenticação 3DS (o desafio volta
 *   para a tela e o resultado é confirmado aqui).
 * - Cobrança idempotente: a mesma chave nunca cobra duas vezes.
 * - Avisos (webhooks): a assinatura de cada aviso é conferida antes de qualquer efeito.
 */

/** Cartão já tokenizado no navegador. */
export interface CardInput {
  token: string;
  holderName: string;
}

/** Titular da cobrança (dados de cobrança da conta). */
export interface Customer {
  name: string;
  document: string;
  email: string;
}

/** O que guardamos do cartão. */
export interface CardDetails {
  providerRef: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

/** Desafio de autenticação do banco (3DS) que a tela apresenta. */
export type Challenge =
  | { kind: 'simulated'; message: string }
  | { kind: 'redirect'; url: string };

export type VerifyResult =
  | { status: 'verified'; card: CardDetails }
  | { status: 'requires_action'; card: CardDetails; challengeRef: string; challenge: Challenge }
  | { status: 'declined'; reason: string };

export type ConfirmResult = { status: 'verified' } | { status: 'declined'; reason: string };

export interface ChargeInput {
  providerRef: string;
  amountCents: number;
  description: string;
  /** Mesma chave = mesma cobrança (o provedor não cobra de novo). */
  idempotencyKey: string;
  invoiceId: string;
  customer: Customer | null;
}

export type ChargeResult =
  | { status: 'paid' | 'pending'; chargeRef: string }
  | { status: 'failed'; chargeRef: string | null; reason: string };

/** Aviso do provedor já conferido e traduzido. */
export interface WebhookEvent {
  id: string;
  type: 'charge.succeeded' | 'charge.failed' | 'charge.pending' | string;
  invoiceId: string | null;
  chargeRef: string | null;
  reason: string | null;
}

export interface PaymentGateway {
  readonly name: string;
  /** O que a tela precisa para tokenizar o cartão (chave pública do provedor; no simulado, os cartões de teste). */
  publicConfig(): Record<string, unknown>;
  verifyCard(card: CardInput, customer: Customer): Promise<VerifyResult>;
  confirmChallenge(challengeRef: string, payload: Record<string, unknown>): Promise<ConfirmResult>;
  charge(input: ChargeInput): Promise<ChargeResult>;
  /** null = assinatura inválida (o aviso é recusado). */
  parseWebhook(rawBody: string, headers: Record<string, string | string[] | undefined>): WebhookEvent | null;
}
