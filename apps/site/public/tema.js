// Antes de a página pintar: acompanha o modo (claro ou escuro) do aparelho de quem visita.
// Fica num arquivo à parte porque a política de segurança do servidor não aceita script dentro do HTML.
(function () {
  try {
    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch (e) {
    document.documentElement.dataset.theme = 'light';
  }
})();
