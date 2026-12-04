import type { FastifyInstance } from 'fastify';
import { planCatalog } from '../domain/entitlements.js';

/**
 * Catálogo dos planos: nomes, preços, o que cada um inclui e a duração do teste grátis. É informação pública
 * (a mesma do site), por isso não pede sessão. A fonte única é domain/entitlements.ts.
 */
export async function planRoutes(app: FastifyInstance) {
  app.get('/api/plans', async () => planCatalog());
}
