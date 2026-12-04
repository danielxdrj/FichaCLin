import { defineConfig, loadEnv, type Plugin } from 'vite';
import { planCatalog } from '../api/src/domain/entitlements';

/**
 * Site institucional: HTML estático (bom para busca) gerado no build.
 *
 * - Planos, preços, teste grátis e o que cada plano inclui vêm da MESMA fonte da API
 *   (apps/api/src/domain/entitlements.ts): mudou lá, muda aqui no próximo build. O mesmo vale para a etiqueta
 *   "em breve" dos recursos que ainda não estão em operação (`COMING_SOON`, no mesmo arquivo).
 * - APP_URL: endereço do sistema, para "Entrar", "Cadastrar" e os botões dos planos
 *   (`/cadastro?plano=…` e `&assinar=1`).
 * - WWW_URL: endereço do próprio site, para o link canônico e o sitemap.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const icon = (name: string) => `<svg class="icon"><use href="#i-${name}" /></svg>`;

function fichaclinSite(appUrl: string, siteUrl: string | null): Plugin {
  const catalog = planCatalog();
  // A lista de recursos mostrada em cada cartão é a do plano mais completo; o que o plano não tem aparece riscado.
  const fullest = catalog.plans.reduce((a, b) => (b.features.length > a.features.length ? b : a));

  const plans = catalog.plans.map((p) => {
    const featured = p.key === fullest.key;
    const signup = `${appUrl}/cadastro?plano=${encodeURIComponent(p.key)}`;
    // O detalhe de cada item fica no HTML (bom para busca e para quem está sem script) e o cartão abre com um clique.
    const details = (list: string[]) =>
      list.length ? `<ul class="plan-detail">${list.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : '';
    const essentials = catalog.essentials.map(
      (e) => `                <li>${icon('check')} <span>${esc(e.label)}${details(e.details)}</span></li>`,
    );
    const items = fullest.features.map((f) => {
      const has = p.features.some((x) => x.key === f.key);
      const soon = has && f.comingSoon ? ' <span class="tag soon">em breve</span>' : '';
      return has
        ? `                <li>${icon('check')} <span>${esc(f.label)}${soon}${details(f.details)}</span></li>`
        : `                <li class="off">${icon('x')} <span>${esc(f.label)}<span class="sr-only"> (não incluído)</span></span></li>`;
    });
    return [
      `            <article class="plan${featured ? ' featured' : ''}" aria-label="Plano ${esc(p.label)}">`,
      `              <header><h3>${esc(p.label)}</h3>${featured ? '<span class="tag">Mais completo</span>' : ''}</header>`,
      `              <p class="plan-price"><strong>${esc(brl(p.monthlyPriceCents))}</strong> <span>por mês</span></p>`,
      '              <ul class="ticks">',
      ...essentials,
      ...items,
      '              </ul>',
      `              <button type="button" class="plan-more" aria-expanded="false">${icon('chevronDown')} <span>Ver tudo o que o plano inclui</span></button>`,
      '              <div class="plan-actions">',
      `                <a class="btn btn-lg${featured ? ' btn-primary' : ''}" href="${esc(signup)}">Testar ${catalog.trialDays} dias grátis</a>`,
      `                <a class="btn btn-lg" href="${esc(`${signup}&assinar=1`)}">Assinar agora</a>`,
      '              </div>',
      '            </article>',
    ].join('\n');
  });

  const clinics =
    `${catalog.includedClinics === 1 ? '1 clínica incluída' : `${catalog.includedClinics} clínicas incluídas`} no plano. Clínica adicional: ` +
    (catalog.additionalClinicPriceCents === null ? 'consulte.' : `${esc(brl(catalog.additionalClinicPriceCents))} por mês.`);

  // Dados estruturados para os buscadores (bloco de dados: não é script executável).
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Fichaclin',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    inLanguage: 'pt-BR',
    description: 'Prontuário odontológico e gestão para clínicas e consultórios: agenda, prontuário, odontograma, anamnese e radiografias.',
    ...(siteUrl ? { url: `${siteUrl}/` } : {}),
    offers: catalog.plans.map((p) => ({ '@type': 'Offer', name: `Plano ${p.label}`, price: (p.monthlyPriceCents / 100).toFixed(2), priceCurrency: 'BRL' })),
  };
  const headSeo = [
    ...(siteUrl ? [`<link rel="canonical" href="${esc(siteUrl)}/" />`, `<meta property="og:url" content="${esc(siteUrl)}/" />`] : []),
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`,
  ].join('\n    ');

  const values: Record<string, string> = {
    APP_URL: esc(appUrl),
    TRIAL_DAYS: String(catalog.trialDays),
    PLANS: plans.join('\n'),
    CLINICS: clinics,
    HEAD_SEO: headSeo,
    YEAR: String(new Date().getFullYear()),
  };

  return {
    name: 'fichaclin-site',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const out = html.replace(/\{\{([A-Z_]+)\}\}/g, (_all, key: string) => {
          if (!(key in values)) throw new Error(`index.html: marcador desconhecido {{${key}}}`);
          return values[key];
        });
        return out;
      },
    },
    // robots.txt e sitemap.xml dependem do endereço do site, por isso saem do build.
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: `User-agent: *\nAllow: /\n${siteUrl ? `Sitemap: ${siteUrl}/sitemap.xml\n` : ''}` });
      if (siteUrl) {
        this.emitFile({
          type: 'asset',
          fileName: 'sitemap.xml',
          source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${esc(siteUrl)}/</loc></url>\n</urlset>\n`,
        });
      }
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, '.', '');
  const trim = (v: string | undefined) => (v ?? '').trim().replace(/\/+$/, '');
  const dev = command === 'serve';
  const appUrl = trim(env.APP_URL) || (dev ? 'http://localhost:5173' : 'https://app.fichaclin.com.br');
  const siteUrl = trim(env.WWW_URL) || (dev ? null : 'https://fichaclin.com.br');
  // Em produção o Caddy encaminha só /api/site/* do endereço do site para a API (deploy/Caddyfile).
  const proxy = { '/api/site': 'http://localhost:3333' };
  return {
    plugins: [fichaclinSite(appUrl, siteUrl)],
    server: { port: 5175, proxy },
    preview: { port: 4175, proxy },
  };
});
