import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

// .env fica na raiz do monorepo e nunca é versionado (REQ-18 da segurança do repositório).
const here = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(here, '../../../.env') });

const isProd = process.env.NODE_ENV === 'production';

function env(name: string, devDefault: string): string {
  const v = process.env[name];
  if (v) return v;
  if (isProd) throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  return devDefault;
}

export const config = {
  isProd,
  port: Number(process.env.API_PORT ?? 3333),
  // Papel da aplicação (fichaclin_app): sem BYPASSRLS, sujeito às políticas de RLS (REQ-26).
  databaseUrl: env('DATABASE_URL', 'postgres://fichaclin_app:dev_app_password@localhost:5434/fichaclin'),
  dpo: {
    // REQ-10: canal do encarregado exibido na tela de Suporte.
    name: process.env.DPO_NAME ?? 'Encarregado (a definir)',
    email: process.env.DPO_EMAIL ?? 'encarregado@fichaclin.example',
  },
  /**
   * E-mail da equipe do Fichaclin que recebe os pedidos de assinatura feitos no Workspace (CONTACT_EMAIL).
   * Sem ele (ou sem provedor de e-mail), o pedido fica só registrado: `npm run account:subscription -- requests`.
   */
  get contactEmail(): string | null {
    return process.env.CONTACT_EMAIL?.trim() || null;
  },
  // Endereço público usado em links enviados por e-mail ou entregues pelo suporte (convites e redefinição de senha).
  publicUrl: (process.env.PUBLIC_URL ?? 'http://localhost:5173').replace(/\/+$/, ''),
  // REQ-27: cookies só por HTTPS em produção. COOKIE_SECURE=false apenas para a stack local em http://localhost.
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProd,
  session: { ttlHours: 12, cookieName: 'fc_session' },
  login: { maxAttempts: 5, lockMinutes: 15 }, // REQ-25
  /**
   * Leitura de radiografia por IA (sugestões que o dentista revisa). DESLIGADA por padrão: liga com
   * AI_RADIOGRAPH_ENABLED=true e credenciais da Anthropic no ambiente (ANTHROPIC_API_KEY, nunca no repositório).
   * Antes de usar com pacientes reais: contrato de tratamento de dados com a Anthropic, política de privacidade e
   * avaliação regulatória (docs/arquitetura/ADR-005-leitura-radiografia-ia.md). Lido na hora, para os testes.
   */
  get aiRadiograph() {
    return {
      enabled: process.env.AI_RADIOGRAPH_ENABLED === 'true',
      model: process.env.AI_RADIOGRAPH_MODEL || 'claude-opus-5-5',
    };
  },
  /**
   * Pagamento por cartão (services/payments). PAYMENT_PROVIDER escolhe o provedor; o "simulated" (padrão fora de
   * produção) usa cartões de teste e é recusado em produção. PAYMENT_WEBHOOK_SECRET confere os avisos do provedor.
   */
  get payments() {
    return {
      provider: process.env.PAYMENT_PROVIDER?.trim() || 'simulated',
      webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET?.trim() || (isProd ? '' : 'segredo-de-avisos-so-para-desenvolvimento'),
    };
  },
};

/**
 * Credenciais do papel DONO do banco: usadas só pelas migrações, pelo seed e pelos CLIs de operação.
 * A API em execução não recebe nem lê estas variáveis (ADR-001): se fosse comprometida, o dono
 * permitiria ignorar o RLS e os gatilhos de imutabilidade.
 */
export const ownerConfig = {
  get databaseUrl(): string {
    return env('DATABASE_OWNER_URL', 'postgres://fichaclin_owner:dev_owner_password@localhost:5434/fichaclin');
  },
  get appDbPassword(): string {
    return env('APP_DB_PASSWORD', 'dev_app_password');
  },
};
