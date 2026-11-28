/*
 * Fichaclin: aplica a aparência guardada neste navegador ANTES de a página aparecer, para não piscar o tema
 * errado ao abrir. Carregado de forma síncrona no <head> do index.html. É um arquivo (e não um script
 * embutido) porque a política de segurança do site só permite scripts do próprio endereço.
 * Mesmas chaves e valores de src/lib/appearance.tsx. Paleta desconhecida cai no Verde Fichaclin pelo CSS.
 */
(function () {
  var MODES = ['system', 'light', 'dark'];
  var MENUS = ['lateral', 'superior'];
  var a = { mode: 'system', palette: 'verde', menu: 'lateral' };
  try {
    var saved = JSON.parse(localStorage.getItem('fichaclin-aparencia') || 'null');
    if (saved && typeof saved === 'object') {
      if (MODES.indexOf(saved.mode) >= 0) a.mode = saved.mode;
      if (typeof saved.palette === 'string' && /^[a-z]{2,20}$/.test(saved.palette)) a.palette = saved.palette;
      if (MENUS.indexOf(saved.menu) >= 0) a.menu = saved.menu;
    } else {
      // Preferência de tema da versão anterior (só claro, escuro ou sistema).
      var legacy = localStorage.getItem('fichaclin-theme');
      if (MODES.indexOf(legacy) >= 0) a.mode = legacy;
    }
  } catch (e) {
    /* armazenamento indisponível: vale o padrão */
  }
  var dark = a.mode === 'dark' || (a.mode === 'system' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  var root = document.documentElement;
  root.setAttribute('data-theme', dark ? 'dark' : 'light');
  root.setAttribute('data-mode', a.mode);
  root.setAttribute('data-palette', a.palette);
  root.setAttribute('data-menu', a.menu);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#121416' : '#faf9f6');
})();
