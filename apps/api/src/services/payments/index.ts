import { config } from '../../config.js';
import { HttpError } from '../../http/errors.js';
import type { PaymentGateway } from './gateway.js';
import { SimulatedGateway } from './simulated.js';

export type { PaymentGateway } from './gateway.js';

/** Novas tentativas de uma cobrança recusada: dias depois do vencimento. Esgotadas, a conta é suspensa. */
export const RETRY_DAYS = [1, 3, 7];

/**
 * Confere se o provedor escolhido pode rodar neste ambiente. O simulado nunca roda em produção: ali, só um
 * provedor real (que ainda precisa ser integrado). Sem provedor válido, o pagamento fica indisponível (503); o
 * resto da API segue funcionando.
 */
export function assertPaymentProvider(provider: string, isProd: boolean, webhookSecret: string): void {
  if (provider === 'simulated') {
    if (isProd) throw new Error('PAYMENT_PROVIDER=simulated não pode ser usado em produção: integre um provedor de pagamento real.');
    return;
  }
  // Ao integrar um provedor real, exigir aqui as credenciais dele e o segredo dos avisos (webhookSecret).
  void webhookSecret;
  throw new Error(`Provedor de pagamento ainda não integrado: ${provider}.`);
}

let gateway: PaymentGateway | null = null;

export function getGateway(): PaymentGateway {
  if (gateway) return gateway;
  const { provider, webhookSecret } = config.payments;
  try {
    assertPaymentProvider(provider, config.isProd, webhookSecret);
  } catch (err) {
    throw new HttpError(503, 'PAYMENTS_UNAVAILABLE', `O pagamento por cartão ainda não está disponível. ${(err as Error).message}`);
  }
  gateway = new SimulatedGateway(webhookSecret);
  return gateway;
}

/** Só para testes: troca o provedor em uso. */
export function setGateway(g: PaymentGateway | null): void {
  gateway = g;
}
