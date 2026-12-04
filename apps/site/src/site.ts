/**
 * Comportamentos do site institucional. A página funciona sem este arquivo (o conteúdo é HTML estático e as
 * âncoras rolam sozinhas); aqui ficam só o menu no celular, a seção ativa, o "voltar ao topo", a demonstração de
 * aparência, o abrir e fechar dos cartões de plano e o envio do Fale conosco.
 */
const root = document.documentElement;
const all = <T extends HTMLElement>(selector: string) => Array.from(document.querySelectorAll<T>(selector));

// ---------------------------------------------------------------- menu (telas pequenas)
const toggle = document.querySelector<HTMLButtonElement>('.nav-toggle');
const nav = document.getElementById('menu');
function setMenu(open: boolean) {
  nav?.classList.toggle('open', open);
  toggle?.setAttribute('aria-expanded', String(open));
}
toggle?.addEventListener('click', () => setMenu(!nav?.classList.contains('open')));
nav?.addEventListener('click', (e) => {
  if ((e.target as Element).closest('a')) setMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') setMenu(false);
});

// ---------------------------------------------------------------- seção ativa no menu
const links = new Map(all<HTMLAnchorElement>('.site-nav ul a').map((a) => [a.hash.slice(1), a]));
if ('IntersectionObserver' in window) {
  const spy = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        links.forEach((a, id) => (id === entry.target.id ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
      }
    },
    { rootMargin: '-45% 0px -50% 0px' },
  );
  all('main > section[id]').forEach((section) => spy.observe(section));
}

// ---------------------------------------------------------------- voltar ao topo
const toTop = document.querySelector<HTMLAnchorElement>('.to-top');
const onScroll = () => {
  if (toTop) toTop.hidden = window.scrollY < 600;
};
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

// ---------------------------------------------------------------- Personalização: experimente nesta página
// Vale só enquanto a página está aberta: nada é gravado no navegador.
function syncAppearance() {
  all('[data-theme-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeSet === root.dataset.theme)));
  all('[data-palette-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.paletteSet === root.dataset.palette)));
}
document.addEventListener('click', (e) => {
  const button = (e.target as Element).closest<HTMLElement>('[data-theme-set], [data-palette-set]');
  if (!button) return;
  if (button.dataset.themeSet) root.dataset.theme = button.dataset.themeSet;
  if (button.dataset.paletteSet) root.dataset.palette = button.dataset.paletteSet;
  syncAppearance();
});
syncAppearance();

// ---------------------------------------------------------------- Planos: o cartão abre e mostra o detalhe
// Sem script o detalhe fica sempre à mostra; com script (classe `js`, posta por public/tema.js antes de a página
// pintar) o cartão começa fechado e abre com um clique em qualquer
// ponto dele (menos nos botões de teste e assinatura). O botão "Ver…" faz o mesmo pelo teclado.
function setPlan(card: HTMLElement, open: boolean) {
  card.classList.toggle('open', open);
  const more = card.querySelector<HTMLButtonElement>('.plan-more');
  more?.setAttribute('aria-expanded', String(open));
  const text = more?.querySelector('span');
  if (text) text.textContent = open ? 'Ver menos' : 'Ver tudo o que o plano inclui';
}
all('.plan').forEach((card) =>
  card.addEventListener('click', (e) => {
    if ((e.target as Element).closest('a')) return;
    setPlan(card, !card.classList.contains('open'));
  }),
);

// ---------------------------------------------------------------- Fale conosco
const form = document.querySelector<HTMLFormElement>('#form-contato');
const status = document.getElementById('contato-status');
function say(text: string, kind: '' | 'ok' | 'error' = '') {
  if (!status) return;
  status.textContent = text;
  status.className = `form-status${kind ? ` ${kind}` : ''}`;
}
form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  const data = Object.fromEntries(new FormData(form));
  if (button) button.disabled = true;
  say('Enviando…');
  try {
    // O cabeçalho x-fichaclin é a proteção contra CSRF da API: só uma página deste endereço consegue enviá-lo.
    const r = await fetch('/api/site/contact', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fichaclin': '1' },
      body: JSON.stringify(data),
    });
    if (r.ok) {
      form.reset();
      say('Mensagem enviada. A resposta vai para o e-mail informado.', 'ok');
    } else {
      const body = (await r.json().catch(() => null)) as { message?: string } | null;
      say(body?.message ?? 'Não foi possível enviar agora. Tente de novo em instantes.', 'error');
    }
  } catch {
    say('Sem conexão com o servidor. Tente de novo em instantes.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
});

export {};
