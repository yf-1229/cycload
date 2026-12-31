// Apply the stored/system theme before first paint: React mounts a tick
// later, and until then a dark device would flash the light canvas.
// Kept as an external file (not an inline <script>) so a future enforced
// CSP can use script-src 'self' without 'unsafe-inline'. The app pages style
// off the .dark class; the static legal/404 pages style off data-theme, so
// both are set here.
(function () {
  var saved = null
  try { saved = localStorage.getItem('cycload_theme') } catch (e) { /* storage unavailable */ }
  var dark = saved === 'dark' || (saved !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  if (!dark) return
  document.documentElement.classList.add('dark')
  var meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', '#0a0a0a')
})()
