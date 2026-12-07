(function () {
  document.documentElement.classList.add('dark');
  document.documentElement.style.colorScheme = 'dark';
  localStorage.setItem('mt.theme', 'dark');
  var lang = localStorage.getItem('mt.lang') || 'ar';
  if (lang !== 'ar' && lang !== 'en') lang = 'ar';
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  var viewport = document.querySelector('meta[name="viewport"]');
  if (viewport && localStorage.getItem('mt.desktopView') === '1') {
    viewport.setAttribute('content', 'width=800, initial-scale=1, viewport-fit=cover');
  }
})();
