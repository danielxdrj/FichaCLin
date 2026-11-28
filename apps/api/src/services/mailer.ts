/**
 * Envio de e-mail transacional (recuperação de senha e, no futuro, convites).
 *
 * O projeto ainda NÃO tem provedor de e-mail configurado (decisão pendente: provedor e credenciais —
 * ver docs/produto/AUDITORIA-E-PLANO.md, D2). Sem provedor, `getMailer()` devolve null e as rotas que
 * dependem de e-mail respondem que o recurso está indisponível — nada é simulado.
 * Para ativar: implementar `Mailer` com o provedor escolhido e registrá-lo com `setMailer` ao subir a API.
 */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

let current: Mailer | null = null;

export function getMailer(): Mailer | null {
  return current;
}

export function setMailer(mailer: Mailer | null): void {
  current = mailer;
}
