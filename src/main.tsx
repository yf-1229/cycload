import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import ErrorBoundary from './components/ErrorBoundary.tsx'
import { t } from './lib/i18n.ts'
import './styles/branchead.css'
import './index.css'

// The last line of defence. The task surfaces have their own boundary, but a
// throw anywhere else must still leave a page that says what happened in words
// and offers a reload — the route is already on this device, so a blank document
// is the one outcome that helps nobody.
function CrashScreen() {
  return <main className="app-crash" role="alert">
    <section className="intro-card">
      <p className="bh-caption">{t('error.appCaption', {})}</p>
      <h1>{t('error.appTitle', {})}</h1>
      <p>{t('error.appBody', {})}</p>
      <div className="intro-actions">
        <button className="intro-primary" onClick={() => location.reload()}>{t('error.reload', {})}</button>
      </div>
    </section>
  </main>
}

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('missing #root element')
ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <ErrorBoundary fallback={<CrashScreen />}>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
