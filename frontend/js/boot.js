// Appliqué avant l'affichage pour éviter un flash de mauvais thème.
(function () {
  try {
    var t = localStorage.getItem('kora_theme') || 'Sombre';
    var light = t === 'Clair' || (t === 'Auto' && window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
    if (localStorage.getItem('kora_zen') === '1') document.documentElement.classList.add('zen');
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', light ? '#f6f5fc' : '#04030b');
  } catch (e) { /* stockage indisponible */ }
})();
