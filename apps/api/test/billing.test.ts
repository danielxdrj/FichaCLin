import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { config } from '../src/config.js';
import { runInvoiceCharges } from '../src/services/billing.js';
import { assertPaymentProvider } from '../src/services/payments/index.js';
import { signSimulatedWebhook } from '../src/services/payments/simulated.js';
import { harness, OWNER_URL, type Session } from './helpers.js';

/**
 * Pagamento por cartão com o provedor simulado: checkout (plano → titular → cartão), verificação do cartão
 * (valor zero e 3DS), cobrança na hora ou no fim do teste, régua de novas tentativas, suspensão por
 * inadimplência, troca do cartão e avisos do provedor (assinatura e idempotência).
 */
let app: FastifyInstance;
let owner: pg.Client;
const h = harness(() => app, () => owner);
const PASSWORD = 'senha-teste-123';

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
});

afterAll(async () => {
  await app.close();
  await owner.end();
  await closePool();
});

const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie']).split(';')[0];

/** O que o tokenizador simulado da tela entrega: nunca o número do cartão. */
const token = (scenario: 'approve' | 'challenge' | 'decline' | 'charge_fail', last4 = '1111', brand = 'visa') =>
  `sim_${Buffer.from(JSON.stringify({ b: brand, l: last4, m: 12, y: new Date().getFullYear() + 3, s: scenario })).toString('base64url')}`;
const card = (scenario: Parameters<typeof token>[0], last4?: string) => ({ token: token(scenario, last4), holderName: 'TITULAR FICTICIO' });
const PROFILE = {
  name: 'Titular Fictício da Silva', document: '529.982.247-25', email: 'cobranca@dev.fichaclin.test', phone: '(21) 98888-7777',
  address: { cep: '26500-000', street: 'Rua Fictícia', number: '10', district: 'Centro', city: 'Nilópolis', state: 'rj' },
};
const PATIENT = { fullName: 'Paciente Fictício', birthDate: '1990-01-01', phone: '(11) 90000-7300' };

async function contract(email: string, clinicName: string, plan = 'simples') {
  const r = await h.anon('POST', '/api/auth/signup', { name: 'Pessoa Fictícia', email, password: PASSWORD, clinicName, plan, cro: 'CRO-RJ 73001', acceptTerms: true });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const session = h.session(cookieOf(r));
  const me = (await session.call('GET', '/api/auth/me')).body;
  return { session, accountId: me.masterOf[0].accountId as string };
}

const base = (accountId: string) => `/api/workspace/accounts/${accountId}`;
const billing = async (s: Session, accountId: string) => (await s.call('GET', `${base(accountId)}/billing`)).body;
const account = async (id: string) => (await owner.query('SELECT * FROM accounts WHERE id = $1', [id])).rows[0];
const expireTrial = (id: string) => owner.query("UPDATE accounts SET trial_ends_at = now() - interval '1 day' WHERE id = $1", [id]);
const checkout = (s: Session, accountId: string, plan: string, c: ReturnType<typeof card>) =>
  s.call('POST', `${base(accountId)}/checkout`, { plan, profile: PROFILE, card: c });

describe('Assinar fora do teste: cobra na hora', () => {
  it('cartão aprovado: a assinatura começa quando o pagamento é aprovado; o cartão fica só como token', async () => {
    const { session, accountId } = await contract('cartao.direto@dev.fichaclin.test', 'Rede Cartão Direto');
    await expireTrial(accountId);
    expect((await session.call('POST', '/api/patients', PATIENT)).body.code).toBe('TRIAL_EXPIRED');

    const r = await checkout(session, accountId, 'max', card('approve'));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ status: 'active', plan: 'max' });
    expect((await session.call('POST', '/api/patients', PATIENT)).status).toBe(201);

    const a = await account(accountId);
    expect(a).toMatchObject({ billing_status: 'active', plan: 'max', billing_collection: 'card', suspension_reason: null });
    expect(Math.abs(new Date(a.current_period_start).getTime() - Date.now())).toBeLessThan(60_000);
    const b = await billing(session, accountId);
    expect(b.collection).toBe('card');
    expect(b.card).toMatchObject({ brand: 'visa', last4: '1111', expMonth: 12, holderName: 'TITULAR FICTICIO' });
    expect(b.card.providerRef).toBeUndefined();
    expect(b.profile).toMatchObject({ name: 'Titular Fictício da Silva', document: '52998224725', address: { state: 'RJ' } });
    expect(b.invoices).toHaveLength(1);
    expect(b.invoices[0]).toMatchObject({ kind: 'subscription', plan: 'max', amountCents: 14990, status: 'paid', attempts: 1 });

    const stored = (await owner.query('SELECT * FROM account_payment_methods WHERE account_id = $1', [accountId])).rows;
    expect(stored).toHaveLength(1);
    expect(stored[0].provider_ref).toMatch(/^simcard_approve_/);
    expect(JSON.stringify(stored)).not.toMatch(/4111\s?1111/);
    const kinds = (await session.call('GET', `${base(accountId)}/subscription`)).body.events.map((e: any) => e.kind);
    expect(kinds.slice(0, 4)).toEqual(['cycle_charge', 'subscription_activated', 'payment_succeeded', 'payment_method_changed']);
    // Já ativa: não assina de novo.
    expect((await checkout(session, accountId, 'max', card('approve'))).status).toBe(409);

    // Migrar para o plano maior com a assinatura no cartão cobra a diferença proporcional na hora.
    const down = await session.call('POST', `${base(accountId)}/subscription/plan`, { plan: 'simples' });
    expect(down.body).toMatchObject({ effect: 'next_cycle', charge: null });
    const back = await session.call('POST', `${base(accountId)}/subscription/plan`, { plan: 'max' });
    expect(back.body).toMatchObject({ effect: 'kept', charge: null });
  });

  it('cartão recusado na verificação ou na cobrança: nada muda e a fatura é anulada', async () => {
    const { session, accountId } = await contract('cartao.recusado@dev.fichaclin.test', 'Rede Cartão Recusado');
    await expireTrial(accountId);
    const declined = await checkout(session, accountId, 'simples', card('decline', '0002'));
    expect(declined.status).toBe(402);
    expect(declined.body).toMatchObject({ code: 'CARD_DECLINED' });
    expect((await billing(session, accountId)).card).toBeNull();

    const failed = await checkout(session, accountId, 'simples', card('charge_fail', '0341'));
    expect(failed.status).toBe(402);
    expect(failed.body.code).toBe('PAYMENT_DECLINED');
    const b = await billing(session, accountId);
    expect(b.invoices[0]).toMatchObject({ status: 'void', attempts: 1 });
    expect((await account(accountId)).billing_status).toBe('trial');
    expect((await session.call('POST', '/api/patients', PATIENT)).body.code).toBe('TRIAL_EXPIRED');

    // Dados inválidos não chegam ao provedor.
    expect((await session.call('POST', `${base(accountId)}/checkout`, { plan: 'simples', profile: { ...PROFILE, document: '111.111.111-11' }, card: card('approve') })).status).toBe(400);
    expect((await session.call('POST', `${base(accountId)}/checkout`, { plan: 'simples', profile: PROFILE, card: { token: 'nao-e-token', holderName: 'X Y' } })).status).toBe(402);
  });

  it('quando o banco pede autenticação (3DS), a assinatura só começa depois da confirmação', async () => {
    const { session, accountId } = await contract('cartao.3ds@dev.fichaclin.test', 'Rede Cartão 3DS');
    await expireTrial(accountId);
    const first = await checkout(session, accountId, 'simples', card('challenge', '3220'));
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ status: 'requires_action', challenge: { kind: 'simulated' } });
    const no = await session.call('POST', `${base(accountId)}/checkout/${first.body.checkoutId}/confirm`, { approved: false });
    expect(no.status).toBe(402);
    expect((await account(accountId)).billing_status).toBe('trial');

    const second = await checkout(session, accountId, 'simples', card('challenge', '3220'));
    const yes = await session.call('POST', `${base(accountId)}/checkout/${second.body.checkoutId}/confirm`, { approved: true });
    expect(yes.status, JSON.stringify(yes.body)).toBe(200);
    expect(yes.body).toEqual({ status: 'active', plan: 'simples' });
    expect((await owner.query('SELECT verified_by FROM account_payment_methods WHERE account_id = $1 AND active', [accountId])).rows[0].verified_by).toBe('3ds');
    // Cada autenticação vale uma vez.
    expect((await session.call('POST', `${base(accountId)}/checkout/${second.body.checkoutId}/confirm`, { approved: true })).status).toBe(409);
  });
});

describe('Assinar durante o teste: a primeira cobrança é no fim do teste', () => {
  it('assina já, cobra no fim do teste e cobra a diferença ao migrar para o plano maior', async () => {
    const { session, accountId } = await contract('cartao.teste@dev.fichaclin.test', 'Rede Cartão Teste');
    const trialEnd = new Date((await account(accountId)).trial_ends_at).toISOString();
    const r = await checkout(session, accountId, 'simples', card('approve', '4444'));
    expect(r.body).toEqual({ status: 'scheduled', plan: 'simples', firstChargeAt: trialEnd });
    let b = await billing(session, accountId);
    expect(b.invoices[0]).toMatchObject({ kind: 'cycle', description: 'Assinatura do plano Simples', status: 'open', amountCents: 8990, attempts: 0 });
    expect(new Date(b.invoices[0].dueAt).toISOString()).toBe(trialEnd);
    expect((await account(accountId)).billing_status).toBe('active');

    // Antes do vencimento a rotina não cobra; no vencimento, cobra.
    await runInvoiceCharges();
    expect((await billing(session, accountId)).invoices[0].status).toBe('open');
    await owner.query("UPDATE account_invoices SET due_at = now() - interval '1 minute' WHERE account_id = $1", [accountId]);
    await runInvoiceCharges();
    b = await billing(session, accountId);
    expect(b.invoices[0]).toMatchObject({ status: 'paid', attempts: 1 });

    const up = await session.call('POST', `${base(accountId)}/subscription/plan`, { plan: 'max' });
    expect(up.body).toMatchObject({ effect: 'immediate', charge: { outcome: 'paid' } });
    b = await billing(session, accountId);
    expect(b.invoices[0]).toMatchObject({ kind: 'upgrade', plan: 'max', status: 'paid', amountCents: up.body.amountCents });
  });

  it('régua: tenta de novo 1, 3 e 7 dias depois; sem sucesso suspende; trocar o cartão paga e reativa', async () => {
    const { session, accountId } = await contract('cartao.regua@dev.fichaclin.test', 'Rede Cartão Régua');
    expect((await checkout(session, accountId, 'simples', card('charge_fail', '0341'))).body.status).toBe('scheduled');
    await owner.query("UPDATE account_invoices SET due_at = now() - interval '1 minute' WHERE account_id = $1", [accountId]);
    const invoice = async () => (await billing(session, accountId)).invoices[0];

    for (const [attempt, days] of [[1, 1], [2, 3], [3, 7]] as const) {
      await runInvoiceCharges();
      const inv = await invoice();
      expect(inv).toMatchObject({ status: 'failed', attempts: attempt });
      const wait = (new Date(inv.nextAttemptAt).getTime() - new Date(inv.dueAt).getTime()) / 86_400_000;
      expect(Math.round(wait)).toBe(days);
      expect((await session.call('GET', base(accountId))).body.account).toMatchObject({ paymentFailed: true, billingStatus: 'active' });
      await owner.query("UPDATE account_invoices SET next_attempt_at = now() - interval '1 minute' WHERE account_id = $1", [accountId]);
    }
    await runInvoiceCharges();
    expect(await invoice()).toMatchObject({ status: 'uncollectible', attempts: 4, nextAttemptAt: null });
    expect(await account(accountId)).toMatchObject({ billing_status: 'suspended', suspension_reason: 'nonpayment' });
    expect((await session.call('POST', '/api/patients', PATIENT)).status).toBe(402);
    // Suspensa por inadimplência não assina de novo: troca o cartão.
    expect((await checkout(session, accountId, 'simples', card('approve'))).status).toBe(409);

    const change = await session.call('POST', `${base(accountId)}/payment-method`, { card: card('approve', '4242') });
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    expect(change.body).toMatchObject({ retried: 1, paid: 1 });
    expect(await account(accountId)).toMatchObject({ billing_status: 'active', suspension_reason: null });
    expect((await session.call('POST', '/api/patients', PATIENT)).status).toBe(201);
    const b = await billing(session, accountId);
    expect(b.card.last4).toBe('4242');
    expect(b.invoices[0].status).toBe('paid');
    const kinds = (await session.call('GET', `${base(accountId)}/subscription`)).body.events.map((e: any) => e.kind);
    expect(kinds.slice(0, 3)).toEqual(['reactivated', 'payment_succeeded', 'payment_method_changed']);
    expect(kinds).toContain('suspended_nonpayment');
    expect(kinds.filter((k: string) => k === 'payment_failed')).toHaveLength(4);
    expect((await owner.query('SELECT count(*)::int AS n FROM account_payment_methods WHERE account_id = $1 AND NOT active', [accountId])).rows[0].n).toBe(1);
  });
});

describe('Avisos do provedor (webhooks)', () => {
  it('confere a assinatura e processa cada aviso uma vez só', async () => {
    const { session, accountId } = await contract('cartao.aviso@dev.fichaclin.test', 'Rede Cartão Aviso');
    await checkout(session, accountId, 'simples', card('approve'));
    const invoiceId = (await billing(session, accountId)).invoices[0].id as string;
    const send = (body: string, signature?: string) =>
      app.inject({ method: 'POST', url: '/api/payments/webhooks/simulated', headers: { 'content-type': 'application/json', ...(signature ? { 'x-fichaclin-signature': signature } : {}) }, payload: body });

    const body = JSON.stringify({ id: `evt_${invoiceId}`, type: 'charge.succeeded', data: { invoiceId, chargeRef: 'simch_aviso' } });
    expect((await send(body)).statusCode).toBe(401);
    expect((await send(body, signSimulatedWebhook(body, 'outro-segredo'))).statusCode).toBe(401);
    // Assinatura antiga (fora da tolerância) também não vale.
    expect((await send(body, signSimulatedWebhook(body, config.payments.webhookSecret, Math.floor(Date.now() / 1000) - 3600))).statusCode).toBe(401);

    const ok = await send(body, signSimulatedWebhook(body, config.payments.webhookSecret));
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ ok: true, outcome: 'paid' });
    expect((await billing(session, accountId)).invoices[0]).toMatchObject({ status: 'paid' });
    const again = await send(body, signSimulatedWebhook(body, config.payments.webhookSecret));
    expect(JSON.parse(again.body)).toEqual({ ok: true, duplicate: true });
    const other = JSON.stringify({ id: `evt2_${invoiceId}`, type: 'charge.failed', data: { invoiceId, reason: 'tarde demais' } });
    expect(JSON.parse((await send(other, signSimulatedWebhook(other, config.payments.webhookSecret))).body)).toEqual({ ok: true, outcome: 'ignored' });
    const succeeded = (await owner.query("SELECT count(*)::int AS n FROM account_billing_events WHERE account_id = $1 AND kind = 'payment_succeeded'", [accountId])).rows[0].n;
    expect(succeeded).toBe(1);
    expect((await owner.query('SELECT outcome FROM payment_webhook_events WHERE event_id = $1', [`evt_${invoiceId}`])).rows[0].outcome).toBe('paid');
  });
});

describe('Quem pode e o que fica fora', () => {
  it('só o responsável paga e muda os dados de cobrança; outro Master consulta; quem é de fora nem vê', async () => {
    const { session, accountId } = await contract('cartao.dono@dev.fichaclin.test', 'Rede Cartão Dono');
    const other = await contract('cartao.outro@dev.fichaclin.test', 'Rede Cartão Outro');
    const ownerId = (await account(accountId)).owner_user_id;
    const otherId = (await owner.query('SELECT id FROM users WHERE email = $1', ['cartao.outro@dev.fichaclin.test'])).rows[0].id;
    await owner.query('INSERT INTO account_masters (account_id, user_id, created_by) VALUES ($1, $2, $3)', [accountId, otherId, ownerId]);

    expect((await other.session.call('GET', `${base(accountId)}/billing`)).status).toBe(200);
    expect((await checkout(other.session, accountId, 'simples', card('approve'))).status).toBe(403);
    expect((await other.session.call('PUT', `${base(accountId)}/billing/profile`, PROFILE)).status).toBe(403);
    const stranger = await contract('cartao.estranho@dev.fichaclin.test', 'Rede Cartão Estranho');
    expect((await stranger.session.call('GET', `${base(accountId)}/billing`)).status).toBe(404);

    // Dados de cobrança: CPF ou CNPJ válidos.
    expect((await session.call('PUT', `${base(accountId)}/billing/profile`, { ...PROFILE, document: '123' })).status).toBe(400);
    expect((await session.call('PUT', `${base(accountId)}/billing/profile`, { ...PROFILE, document: '11.222.333/0001-81' })).status).toBe(200);
    expect((await billing(session, accountId)).profile.document).toBe('11222333000181');
    // Sem assinatura, o cartão é cadastrado no checkout.
    expect((await session.call('POST', `${base(accountId)}/payment-method`, { card: card('approve') })).status).toBe(409);
    // O pedido de assinatura à equipe do Fichaclin não existe mais.
    expect((await session.call('POST', `${base(accountId)}/subscription/request`, { plan: 'max' })).status).toBe(404);
    // A tela recebe os cartões de teste do simulado.
    expect((await session.call('GET', '/api/payments/config')).body).toMatchObject({ provider: 'simulated', testCards: expect.arrayContaining([expect.objectContaining({ number: '4111 1111 1111 1111' })]) });
  });

  it('o provedor simulado não roda em produção', () => {
    expect(() => assertPaymentProvider('simulated', true, 'segredo')).toThrow(/produção/);
    expect(() => assertPaymentProvider('simulated', false, '')).not.toThrow();
    expect(() => assertPaymentProvider('pagamentos-sa', false, 'segredo')).toThrow(/não integrado/);
  });
});
