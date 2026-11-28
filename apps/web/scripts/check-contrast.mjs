// Confere o contraste (WCAG AA) de todas as combinações de paleta × modo definidas em src/styles/tokens.css.
// Uso: npm run check:contrast -w apps/web   (sai com erro se algum par ficar abaixo do mínimo)
//
// Como lê o CSS: blocos com ":root" formam a base (paleta padrão e tokens do modo claro); blocos
// [data-palette='x'] trazem os valores crus de cada paleta; blocos ":root[data-theme='dark']" trazem a base
// grafite e a troca para a variação escura. Os tokens semânticos são resolvidos como o navegador faria.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const css = readFileSync(fileURLToPath(new URL('../src/styles/tokens.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const blocks = [];
for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const selectors = m[1].split(',').map((s) => s.trim().replace(/"/g, "'"));
  const decls = {};
  for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) decls[d[1]] = d[2].trim();
  blocks.push({ selectors, decls });
}
const palettes = [...new Set(blocks.flatMap((b) => b.selectors).map((s) => s.match(/^\[data-palette='([\w-]+)'\]$/)?.[1]).filter(Boolean))];

function env(palette, mode) {
  const out = {};
  const take = (pred) => blocks.filter((b) => b.selectors.some(pred)).forEach((b) => Object.assign(out, b.decls));
  take((s) => s === ':root');
  take((s) => s === `[data-palette='${palette}']`);
  if (mode === 'dark') take((s) => s === ":root[data-theme='dark']");
  return out;
}

function resolve(vars, value, depth = 0) {
  if (depth > 20) throw new Error(`referência circular em ${value}`);
  return value.replace(/var\((--[\w-]+)(?:\s*,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g, (_, name, fallback) => {
    if (vars[name] !== undefined) return resolve(vars, vars[name], depth + 1);
    if (fallback !== undefined) return resolve(vars, fallback.trim(), depth + 1);
    throw new Error(`${name} não definida`);
  });
}

function rgb(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}
const lin = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
function lab([r, g, b]) {
  const [R, G, B] = [r, g, b].map(lin);
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const deltaE = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));

// [primeiro plano, fundo, mínimo, onde aparece]
const PAIRS = [
  ['--color-on-primary', '--color-primary', 4.5, 'texto do botão principal'],
  ['--color-on-primary', '--color-primary-hover', 4.5, 'botão principal com o mouse em cima'],
  ['--color-on-primary', '--color-primary-active', 4.5, 'botão principal pressionado'],
  ['--color-link', '--neutral-surface', 4.5, 'link sobre cartão'],
  ['--color-link', '--neutral-bg', 4.5, 'link sobre o fundo'],
  ['--color-link-hover', '--neutral-surface', 4.5, 'link com o mouse em cima'],
  ['--nav-active-ink', '--nav-active-bg', 4.5, 'item de menu selecionado'],
  ['--color-primary-ink', '--neutral-surface', 4.5, 'texto na cor da paleta'],
  ['--color-primary-ink', '--neutral-bg', 4.5, 'texto na cor da paleta sobre o fundo'],
  ['--text-default', '--color-primary-soft', 4.5, 'linha ou dente selecionado'],
  ['--text-muted', '--color-primary-soft', 4.5, 'texto secundário em linha selecionada'],
  ['--color-primary', '--neutral-surface', 3, 'foco, bordas ativas e interruptores'],
  ['--color-primary', '--neutral-bg', 3, 'foco sobre o fundo'],
  ['--nav-active-bar', '--sidebar-bg', 3, 'marca do item de menu selecionado'],
  ['--text-default', '--color-selection', 4.5, 'texto selecionado'],
  ['--text-default', '--color-accent-soft', 4.5, 'destaque do horário atual'],
  ['--inverse-text', '--inverse-bg', 4.5, 'aviso temporário'],
  ['--inverse-accent', '--inverse-bg', 3, 'ícone do aviso temporário'],
  ['--brand-surface-ink', '--brand-surface', 4.5, 'título da tela de entrada'],
  ['--brand-surface-muted', '--brand-surface', 4.5, 'texto da tela de entrada'],
];
// Independem da paleta: conferidos uma vez por modo.
const BASE_PAIRS = [
  ['--text-default', '--neutral-bg', 4.5, 'texto'], ['--text-default', '--neutral-surface-alt', 4.5, 'texto em área alternativa'],
  ['--text-muted', '--neutral-surface', 4.5, 'texto secundário'], ['--text-muted', '--neutral-surface-alt', 4.5, 'texto secundário em área alternativa'],
  ['--text-subtle', '--neutral-surface', 4.5, 'texto de apoio'], ['--text-subtle', '--neutral-bg', 4.5, 'texto de apoio sobre o fundo'],
  ['--sidebar-text', '--sidebar-bg', 4.5, 'menu lateral'], ['--input-border', '--neutral-surface', 3, 'borda de campo'],
  ...['success', 'warning', 'danger', 'info'].flatMap((k) => [
    [`--${k}`, `--${k}-soft`, 4.5, `${k}: texto sobre o fundo do aviso`], [`--${k}`, '--neutral-surface', 4.5, `${k}: texto sobre cartão`],
  ]),
  ['--text-default', '--kind-consulta-soft', 4.5, 'agenda: consulta'], ['--kind-consulta', '--kind-consulta-soft', 3, 'agenda: marca de consulta'],
  ['--text-default', '--kind-retorno-soft', 4.5, 'agenda: retorno'], ['--kind-retorno', '--kind-retorno-soft', 3, 'agenda: marca de retorno'],
  ['--inverse-danger', '--inverse-bg', 3, 'ícone de erro no aviso temporário'],
];

let failures = 0;
const check = (vars, [fg, bg, min, where], label) => {
  const a = rgb(resolve(vars, `var(${fg})`)), b = rgb(resolve(vars, `var(${bg})`));
  if (!a || !b) throw new Error(`${label}: ${fg} ou ${bg} não é uma cor hexadecimal`);
  const r = ratio(a, b);
  if (r < min) { failures++; console.log(`  FALHA ${label}: ${where} (${fg} sobre ${bg}) = ${r.toFixed(2)}:1, mínimo ${min}:1`); }
  return r;
};

for (const mode of ['light', 'dark']) {
  const vars = env(palettes[0], mode);
  const worst = Math.min(...BASE_PAIRS.map((p) => check(vars, p, `base ${mode}`)));
  console.log(`base ${mode === 'light' ? 'clara' : 'escura'}: ${BASE_PAIRS.length} pares, menor contraste ${worst.toFixed(2)}:1`);
}
for (const palette of palettes) {
  for (const mode of ['light', 'dark']) {
    const vars = env(palette, mode);
    const ratios = PAIRS.map((p) => check(vars, p, `${palette} ${mode}`));
    const dE = deltaE(rgb(resolve(vars, 'var(--color-primary)')), rgb(resolve(vars, 'var(--danger)')));
    if (dE < 15) { failures++; console.log(`  FALHA ${palette} ${mode}: cor principal parecida demais com a de erro (ΔE ${dE.toFixed(1)}, mínimo 15)`); }
    console.log(`${palette.padEnd(9)} ${mode === 'light' ? 'claro ' : 'escuro'}  menor contraste ${Math.min(...ratios).toFixed(2)}:1 · distância da cor de erro ΔE ${dE.toFixed(0)}`);
  }
}
// A prévia da tela de entrada é sempre clara (cartões brancos), em qualquer modo.
for (const palette of palettes) check({ ...env(palette, 'light'), '--white': '#ffffff' }, ['--pal-l-ink', '--white', 4.5, 'horário na prévia da tela de entrada'], palette);

console.log(failures ? `\n${failures} par(es) abaixo do mínimo.` : `\nTodas as ${palettes.length * 2} combinações passaram.`);
process.exit(failures ? 1 : 0);
