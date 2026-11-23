import React from 'react'
import ReactDOM from 'react-dom/client'
import TrialMapView from './components/TrialMapView.jsx'
// The prototype is a page of the same product, so it loads the shared tokens
// instead of the unstyled h1 + full-bleed map it used to render: /trial/ is
// reachable and previous rounds left it looking like a different site.
import './styles/branchead.css'
import './trial.css'

// Same key and same precedence as the app and the legal pages: the saved
// choice wins, and the system preference only decides before one exists.
function applySavedTheme() {
  let saved = null
  try {
    saved = localStorage.getItem('cycload_theme')
  } catch { /* Storage unavailable: keep the system preference. */ }
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved
  else if (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.dataset.theme = 'dark'
  }
}
applySavedTheme()

ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode>
  <main className="trial-shell">
    <header className="trial-head">
      <img className="trial-mark" src="/favicon.svg" alt="" width="24" height="24" />
      <span className="trial-word">Cycload</span>
      <p className="trial-caption">03 — 地図試作</p>
      <a className="trial-back" href="/">地図に戻る</a>
      {/* The prototype has no document footer either; the family link rides
          in the brand pill, last. */}
      <a className="trial-back trial-family" href="https://branchead.com/" rel="noopener"><span className="label-full">branchead.com</span><span className="label-short">branchead</span> ↗</a>
    </header>
    <TrialMapView />
  </main>
</React.StrictMode>)
