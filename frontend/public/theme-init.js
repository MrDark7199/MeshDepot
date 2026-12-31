// Runs before the first paint, so that a light page does not flash dark while the
// app is still loading. A file of its own because the content security policy
// allows no inline scripts. ThemeContext.tsx takes over from here and owns the
// keys and defaults used below.
(function () {
  var root = document.documentElement
  try {
    var color = localStorage.getItem('meshdepot_theme')
    if (color !== 'light' && color !== 'dark' && color !== 'tokyo' && color !== 'sunny') {
      color = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    root.dataset.color = color
    root.dataset.theme = color === 'light' ? 'light' : 'dark'
    root.toggleAttribute('data-glass', color === 'tokyo' || color === 'sunny')
    root.dataset.layout = localStorage.getItem('meshdepot_layout') || 'refined'
  } catch (_) { /* storage blocked: the attributes in the page stay */ }
})()
