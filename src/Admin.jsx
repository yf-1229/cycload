import { useState, useEffect } from 'react'
import { getFlaggedReports, moderateReport, isApiConfigured } from './lib/storage.js'

const LABELS = { road: '道路', information: '便利情報' }
const HAZARDS = { traffic: '車との接触', surface: '路面の劣化', slope: '急勾配', construction: '工事', width: '道幅の不足', obstruction: '障害物・通行止め', other: 'その他' }

// Mirrors App.jsx: the saved preference wins, and the OS setting is only
// consulted while nothing has been chosen yet. Both pages read one key, so the
// theme follows the operator from the map to the moderation screen.
function readPreference(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback } catch { return fallback }
}

function writePreference(key, value) {
  try { localStorage.setItem(key, value) } catch { /* Ignore unavailable storage. */ }
}

// Jev answers are advisory signals for a human reviewer, never an automatic verdict.
function readAnalysis(raw) {
  if (!raw) return null
  try { return typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return null }
}

function AnalysisNote({ raw }) {
  const analysis = readAnalysis(raw)
  if (!analysis) return null
  const hazard = HAZARDS[analysis.hazard_type]
  return <p className="admin-analysis">
    AI判定（参考）:
    {analysis.suspicious_report === true ? ' 内容が不自然です' : analysis.suspicious_report === false ? ' 内容は自然です' : ''}
    {analysis.description_matches_category === false ? ' カテゴリと内容が一致しません' : ''}
    {analysis.description_matches_difficulty === false ? ' 走りにくさと内容が一致しません' : ''}
    {hazard ? ` 主な危険: ${hazard}` : ''}
    {analysis.likely_temporary === true ? ' 一時的な要因の可能性' : ''}
  </p>
}

export default function Admin() {
  const [token, setToken] = useState(() => { try { return sessionStorage.getItem('cycload_admin_token') || '' } catch { return '' } })
  const [flags, setFlags] = useState([]), [loading, setLoading] = useState(false), [error, setError] = useState('')
  // Nothing has been fetched yet is not the same as fetched and found nothing,
  // so the empty state has to remember whether a load has completed.
  const [loaded, setLoaded] = useState(false)
  const [darkMode, setDarkMode] = useState(() => readPreference('cycload_theme', null) === 'dark' || (readPreference('cycload_theme', null) === null && matchMedia('(prefers-color-scheme: dark)').matches))
  // Same placement as App.jsx: tokens on <html> so body inherits them too.
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', darkMode ? '#0a0a0a' : '#f5f5f5')
  }, [darkMode])

  function toggleTheme() { setDarkMode((current) => { writePreference('cycload_theme', current ? 'light' : 'dark'); return !current }) }

  async function load() {
    setLoading(true); setError('')
    try { const data = await getFlaggedReports(token); try { sessionStorage.setItem('cycload_admin_token', token) } catch { /* Storage may be unavailable. */ } setFlags(data); setLoaded(true) }
    catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  async function moderate(reportId, action) {
    if (action === 'delete' && !window.confirm('この投稿を完全に削除しますか？')) return
    setError('')
    try { await moderateReport(reportId, action, token); setFlags((current) => current.filter((flag) => flag.report_id !== reportId)) }
    catch (e) { setError(e.message) }
  }

  return <main className="admin-page">
    <header className="admin-header"><div><h1>Cycload 管理</h1><p>虚偽・不適切な投稿の確認</p></div><div className="admin-header-actions"><button className="theme-toggle" onClick={toggleTheme} aria-pressed={darkMode} title={darkMode ? 'ライトモードにする' : 'ダークモードにする'}>{darkMode ? 'ライト' : 'ダーク'}</button><a href="../">地図へ戻る</a></div></header>
    {!isApiConfigured && <p className="admin-notice">管理画面には VITE_API_ENDPOINT の設定が必要です。</p>}
    <section className="admin-login"><label htmlFor="admin-token">管理者トークン</label><div><input id="admin-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="current-password"/><button onClick={load} disabled={!token || loading || !isApiConfigured}>{loading ? '読込中…' : '通報を読み込む'}</button></div>{error&&<p className="form-error" role="alert">{error}</p>}</section>
    <section className="admin-list" aria-live="polite">
      {!loading && flags.length === 0 && <p className="admin-empty">{loaded ? '読み込みました。現在、未処理の通報はありません。' : '通報を読み込むと、未処理の項目がここに表示されます。'}</p>}
      {flags.map((flag) => <article className="admin-card" key={flag.flag_id}>
        <div className="admin-card-head"><strong>{LABELS[flag.report_type] || flag.report_type}</strong><span>{new Date(flag.flagged_at).toLocaleString('ja-JP')}</span></div>
        <h2>{flag.title || (flag.report_type === 'road' ? '道路情報' : '名称なし')}</h2>
        <p><b>通報理由:</b> {flag.reason}</p>{flag.description&&<p>{flag.description}</p>}<AnalysisNote raw={flag.analysis}/>
        <p className="admin-coords">{Number(flag.lat).toFixed(5)}, {Number(flag.lng).toFixed(5)}</p>
        <div className="admin-actions"><button onClick={() => moderate(flag.report_id, 'keep')}>公開を維持</button><button onClick={() => moderate(flag.report_id, 'hide')}>非表示</button><button className="danger" onClick={() => moderate(flag.report_id, 'delete')}>削除</button></div>
      </article>)}
    </section>
    <footer className="admin-footer"><p>© 2026 Yuta Fujiwara · <a href="https://branchead.com/" rel="noopener">branchead.com ↗</a></p></footer>
  </main>
}
