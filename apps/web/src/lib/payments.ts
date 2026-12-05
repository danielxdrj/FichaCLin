import { useEffect, useState } from 'react';
import { api } from './api';

/**
 * Cartão de crédito na tela. O NÚMERO DO CARTÃO E O CVV NUNCA VÃO PARA A API DO FICHACLIN: o tokenizador entrega o
 * cartão ao provedor de pagamento e a API recebe só o token (com a bandeira e o final, para mostrar na tela).
 *
 * Hoje o provedor é o SIMULADO (desenvolvimento e demonstração): o "tokenizador" roda aqui mesmo e monta um token
 * de teste. Ao integrar um provedor real, `tokenizeCard` passa a chamar o SDK dele (que envia o cartão direto ao
 * provedor) e nada mais muda nas telas.
 */
export interface PaymentsConfig {
  provider: string;
  testCards?: { number: string; brand: string; label: string }[];
}

export interface CardForm {
  number: string;
  holderName: string;
  /** "MM/AA" */
  expiry: string;
  cvc: string;
}

export const BRAND_LABEL: Record<string, string> = {
  visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', elo: 'Elo', hipercard: 'Hipercard',
  diners: 'Diners Club', discover: 'Discover', jcb: 'JCB', outra: 'Cartão',
};

export const digitsOf = (v: string) => v.replace(/\D/g, '');

/** Bandeira pelo início do número (as do Brasil primeiro: Elo e Hipercard começam como Visa/Mastercard). */
export function cardBrand(number: string): string {
  const d = digitsOf(number);
  if (/^(4011(78|79)|43(1274|8935)|45(1416|7393|763(1|2))|50(4175|6699|67[0-7][0-9]|9[0-9]{3})|627780|63(6297|6368)|650(0|4|5|9)|6516|6550)/.test(d)) return 'elo';
  if (/^(606282|3841)/.test(d)) return 'hipercard';
  if (/^4/.test(d)) return 'visa';
  if (/^(5[1-5]|2(2[2-9]|[3-6]|7[01]|720))/.test(d)) return 'mastercard';
  if (/^3[47]/.test(d)) return 'amex';
  if (/^3(0[0-5]|[68])/.test(d)) return 'diners';
  if (/^(6011|65)/.test(d)) return 'discover';
  if (/^35/.test(d)) return 'jcb';
  return 'outra';
}

/** Dígito verificador (Luhn). */
export function luhnValid(number: string): boolean {
  const d = digitsOf(number);
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

/** "4111 1111 1111 1111" (American Express: 4-6-5). */
export function maskCardNumber(v: string): string {
  const d = digitsOf(v).slice(0, 19);
  if (cardBrand(d) === 'amex') return [d.slice(0, 4), d.slice(4, 10), d.slice(10, 15)].filter(Boolean).join(' ');
  return d.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function maskExpiry(v: string): string {
  const d = digitsOf(v).slice(0, 4);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}

/** Confere o cartão antes de tokenizar. Devolve a mensagem do primeiro problema, ou null. */
export function cardProblem(c: CardForm): string | null {
  if (!luhnValid(c.number)) return 'Número do cartão inválido. Confira os números.';
  if (c.holderName.trim().length < 2) return 'Informe o nome impresso no cartão.';
  const m = /^(\d{2})\/(\d{2})$/.exec(c.expiry);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) return 'Informe a validade no formato MM/AA.';
  const year = 2000 + Number(m[2]);
  const now = new Date();
  if (year < now.getFullYear() || (year === now.getFullYear() && Number(m[1]) < now.getMonth() + 1)) return 'Cartão vencido.';
  const cvcLen = cardBrand(c.number) === 'amex' ? 4 : 3;
  if (digitsOf(c.cvc).length !== cvcLen) return `Informe o código de segurança (${cvcLen} números, no verso do cartão).`;
  return null;
}

/** Entrega o cartão ao provedor e devolve só o token (o que vai para a API). */
export async function tokenizeCard(config: PaymentsConfig, c: CardForm): Promise<{ token: string; holderName: string; brand: string; last4: string }> {
  const problem = cardProblem(c);
  if (problem) throw new Error(problem);
  const number = digitsOf(c.number);
  const [mm, yy] = c.expiry.split('/');
  const brand = cardBrand(number);
  const last4 = number.slice(-4);
  if (config.provider !== 'simulated') throw new Error('O pagamento por cartão ainda não está disponível.');
  // Simulado: o comportamento do cartão de teste vai no token (o provedor real decide pelo cartão).
  const test = config.testCards?.find((t) => digitsOf(t.number) === number);
  const scenario = test ? SCENARIO_OF[digitsOf(test.number)] ?? 'approve' : 'approve';
  const payload = JSON.stringify({ b: brand, l: last4, m: Number(mm), y: 2000 + Number(yy), s: scenario });
  const token = `sim_${btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  return { token, holderName: c.holderName.trim().toUpperCase(), brand, last4 };
}

const SCENARIO_OF: Record<string, string> = {
  '4111111111111111': 'approve',
  '5555555555554444': 'approve',
  '4000000000003220': 'challenge',
  '4000000000000002': 'decline',
  '4000000000000341': 'charge_fail',
};

/** Configuração do provedor (carregada uma vez por tela). */
export function usePaymentsConfig() {
  const [config, setConfig] = useState<PaymentsConfig | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<PaymentsConfig>('/payments/config').then(setConfig).catch(setError);
  }, []);
  return { config, error };
}
