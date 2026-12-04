import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { DEV_PASSWORD, DEV_USERS } from '../src/db/seed.js';
import { currentTotp } from '../src/services/totp.js';

export const OWNER_URL = 'postgres://fichaclin_owner:dev_owner_password@localhost:5434/fichaclin_test';
export const APP_URL = 'postgres://fichaclin_app:dev_app_password@localhost:5434/fichaclin_test';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface Res {
  status: number;
  body: any;
  headers: Record<string, unknown>;
}
export interface Session {
  cookie: string;
  call: (method: Method, url: string, body?: unknown) => Promise<Res>;
  /** Chamada do workspace: o Master age sobre uma clínica da conta pelo cabeçalho, sem entrar nela. */
  manage: (clinicId: string, method: Method, url: string, body?: unknown) => Promise<Res>;
}

/** Utilitários de teste ligados a uma instância da API e a uma conexão com o papel dono (só para preparar dados). */
export function harness(getApp: () => FastifyInstance, getOwner: () => pg.Client) {
  const parse = (r: { statusCode: number; body: string; headers: Record<string, unknown> }): Res => {
    let body: any = null;
    try {
      body = r.body ? JSON.parse(r.body) : null;
    } catch {
      body = r.body;
    }
    return { status: r.statusCode, body, headers: r.headers };
  };

  function session(cookie: string): Session {
    return {
      cookie,
      call: async (method, url, body) =>
        parse(await getApp().inject({ method, url, headers: { cookie, 'x-fichaclin': '1' }, payload: body as any })),
      manage: async (clinicId, method, url, body) =>
        parse(await getApp().inject({ method, url, headers: { cookie, 'x-fichaclin': '1', 'x-fichaclin-clinic': clinicId }, payload: body as any })),
    };
  }

  async function anon(method: Method, url: string, body?: unknown): Promise<Res> {
    return parse(await getApp().inject({ method, url, headers: { 'x-fichaclin': '1' }, payload: body as any }));
  }

  /** O mesmo código TOTP não vale duas vezes (anti-reuso): nos testes, vários logins seguidos usam o código do momento. */
  async function resetTotpStep(email: string) {
    await getOwner().query('UPDATE users SET totp_last_step = NULL WHERE email = $1', [email]);
  }

  async function loginWith(email: string, password: string, opts: { totpSecret?: string; clinicId?: string | null } = {}): Promise<Session> {
    const res = await getApp().inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-fichaclin': '1' }, payload: { email, password } });
    expect(res.statusCode).toBe(200);
    const s = session(String(res.headers['set-cookie']).split(';')[0]);
    const me = (await s.call('GET', '/api/auth/me')).body;
    if (me.mfa.required && !me.mfa.verified && opts.totpSecret) {
      await resetTotpStep(email);
      expect((await s.call('POST', '/api/auth/2fa/verify', { code: currentTotp(opts.totpSecret) })).status).toBe(200);
    }
    const pending = (await s.call('GET', '/api/legal/pending')).body?.documents ?? [];
    if (pending.length) await s.call('POST', '/api/legal/accept', { documentIds: pending.map((d: any) => d.id) });
    if (opts.clinicId) expect((await s.call('POST', '/api/auth/select-clinic', { clinicId: opts.clinicId })).status).toBe(200);
    return s;
  }

  async function loginDev(key: (typeof DEV_USERS)[number]['key'], clinicId: string | null): Promise<Session> {
    const u = DEV_USERS.find((x) => x.key === key)!;
    return loginWith(u.email, DEV_PASSWORD, { totpSecret: u.totp ?? undefined, clinicId });
  }

  /** Convida pelo link de uso único e cria a conta como a própria pessoa faria (o dono não define senha). */
  async function inviteAndRegister(by: Session, p: { email: string; name: string; role: string; cro?: string; password: string }) {
    const inv = await by.call('POST', '/api/invitations', { email: p.email, role: p.role, name: p.name, cro: p.cro });
    expect(inv.status).toBe(201);
    const token = String(inv.body.link).split('/convite#')[1];
    const reg = await anon('POST', '/api/invitations/register', { token, name: p.name, cro: p.cro, password: p.password, acceptTerms: true });
    expect(reg.status).toBe(201);
    const s = session(String(reg.headers['set-cookie']).split(';')[0]);
    return { token, session: s, clinicId: reg.body.clinicId as string };
  }

  /**
   * Contrata pelo cadastro público (teste grátis) e devolve a sessão de quem contratou: Master da conta e, por
   * informar o CRO, dentista do consultório (já entra nele). Sem CRO a pessoa seria só Master (ver workspace.test.ts).
   */
  async function signup(email: string, clinicName: string, password = 'senha-teste-123') {
    const r = await anon('POST', '/api/auth/signup', { name: 'Dono Teste', email, password, clinicName, cro: 'CRO-SP 99999', plan: 'simples', acceptTerms: true });
    expect(r.status).toBe(201);
    const s = session(String(r.headers['set-cookie']).split(';')[0]);
    const clinicId = (await s.call('GET', '/api/auth/me')).body.current.clinicId as string;
    return { session: s, clinicId, password };
  }

  return { session, anon, resetTotpStep, loginWith, loginDev, inviteAndRegister, signup };
}

/** PNG 1×1 válido (68 bytes). */
export const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
