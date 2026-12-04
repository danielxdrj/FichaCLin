import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { getPool } from '../db/pool.js';
import { getMailer } from '../services/mailer.js';
import { rateLimit, RULES } from '../services/rate-limit.js';

const contactSchema = z.object({
  name: z.string().trim().min(2, 'Informe o seu nome').max(120, 'O nome pode ter até 120 caracteres'),
  email: z.string().trim().toLowerCase().min(5, 'Informe um e-mail válido').max(254, 'Informe um e-mail válido').email('Informe um e-mail válido'),
  phone: z.string().trim().regex(/^[\d\s()+.-]{8,30}$/, 'Informe o telefone com DDD').or(z.literal('')).optional(),
  message: z.string().trim().min(10, 'Escreva a mensagem (mínimo de 10 caracteres)').max(4000, 'A mensagem pode ter até 4.000 caracteres'),
  /** Campo-armadilha: fica escondido no formulário. Pessoas não preenchem; robôs, sim. */
  website: z.string().max(200).optional(),
});
type Contact = z.infer<typeof contactSchema>;

/** Avisa a equipe da mensagem nova. Só com provedor de e-mail e destino configurados; nunca simula. */
async function notify(req: FastifyRequest, c: Contact): Promise<void> {
  const mailer = getMailer();
  const to = config.contactEmail;
  if (!mailer || !to) return;
  try {
    await mailer.send({
      to,
      subject: `Fale conosco do site: ${c.name}`,
      text: [
        'Mensagem enviada pelo formulário do site.',
        '',
        `Nome: ${c.name}`,
        `E-mail: ${c.email}`,
        `Telefone: ${c.phone || 'não informado'}`,
        '',
        c.message,
        '',
        'Depois de responder, marque como atendida: npm run site:contacts -- done --id <id>',
      ].join('\n'),
    });
  } catch (err) {
    req.log.error({ err: (err as Error).message }, 'falha ao avisar a equipe da mensagem do site');
  }
}

/**
 * Rotas do site institucional. O site é estático e fica em outro endereço; por ele só chega à API o que está
 * em /api/site/* (ver deploy/Caddyfile).
 */
export async function siteRoutes(app: FastifyInstance) {
  // "Fale conosco": público, sem sessão. A mensagem fica gravada para a equipe (comando site:contacts) e o papel
  // da aplicação não consegue lê-la de volta (migração 019).
  app.post('/api/site/contact', { preHandler: rateLimit(RULES.siteContactIp, (r) => r.ip) }, async (req, reply) => {
    const body = contactSchema.parse(req.body);
    // Robô: responde como se tivesse dado certo, sem gravar nem avisar ninguém.
    if (body.website) return reply.code(201).send({ ok: true });
    await getPool().query('INSERT INTO site_contacts (name, email, phone, message) VALUES ($1, $2, $3, $4)', [
      body.name, body.email, body.phone || null, body.message,
    ]);
    await notify(req, body);
    return reply.code(201).send({ ok: true });
  });
}
