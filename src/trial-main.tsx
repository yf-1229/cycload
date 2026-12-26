import React from 'react'
import ReactDOM from 'react-dom/client'
import TrialMapView from './components/TrialMapView.tsx'
import { I18nProvider } from './components/I18nProvider.tsx'
import { detectLanguage, setLanguage, translate } from './lib/i18n.ts'
import type { Language } from './lib/types.ts'
import { FEEDBACK_URL } from './lib/links.ts'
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

const language = detectLanguage() as Language
setLanguage(language)
document.documentElement.lang = language
const t = (key: string, params?: Record<string, unknown>) => translate(key, params, language)

// The prototype is a public page, so its JA / EN links navigate to the two
// static entry points instead of swapping state in place.
function choose(target: string) {
  try { localStorage.setItem('cycload_lang', target) } catch { /* Storage unavailable. */ }
}

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('missing #root element')
ReactDOM.createRoot(rootElement).render(<React.StrictMode>
  <I18nProvider language={language}>
    <main className="trial-shell">
      <header className="trial-head">
        <img className="trial-mark" src="/favicon.svg" alt="" width="24" height="24" />
        <span className="trial-word">Cycload</span>
        <p className="trial-caption">{t('trial.caption', {})}</p>
        <a className="trial-back" href="/">{t('trial.back', {})}</a>
        <nav className="trial-lang" aria-label={t('lang.group', {})}>
          <a href="/" aria-current={language === 'ja' ? 'true' : undefined} onClick={() => choose('ja')}>JA</a>
          <a href="/en/" aria-current={language === 'en' ? 'true' : undefined} onClick={() => choose('en')}>EN</a>
        </nav>
        {/* A prototype is exactly where someone hits a confusing thing, so the
            feedback route has to be here too (#52) — not only one page into the
            app. The pill wraps on phones instead of overflowing: brand line,
            back link, language switch and these two links do not fit one 320px
            row. */}
        <a className="trial-back trial-feedback" href={FEEDBACK_URL} target="_blank" rel="noopener"><span className="label-full">{t('app.feedback', {})}</span><span className="label-short">{t('app.feedbackShort', {})}</span> ↗</a>
        {/* The prototype has no document footer either; the family link rides
            in the brand pill, last. */}
        <a className="trial-back trial-family" href="https://branchead.com/" rel="noopener"><span className="label-full">branchead.com</span><span className="label-short">branchead</span> ↗</a>
      </header>
      <TrialMapView />
    </main>
  </I18nProvider>
</React.StrictMode>)
