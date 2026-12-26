import { useState, useEffect } from 'react'
import { getFlaggedReports, moderateReport, logoutAdmin, getAdminLoginUrl, isApiConfigured } from './lib/storage.ts'
import type { AdminFlag } from './lib/types.ts'

const LABELS: Record<string, string> = { road: '道路', information: '便利情報' }
const HAZARDS: Record<string, string> = { traffic: '車との接触', surface: '路面の劣化', slope: '急勾配', construction: '工事', width: '道幅の不足', obstruction: '障害物・通行止め', other: 'その他' }

/** One row of /api/admin/flags as the Worker serializes it (D1 row to JSON). */
type FlaggedReport = AdminFlag

/** Shape of the Jev analysis JSON stored on a flag; every field is advisory. */
interface AnalysisData {
  hazard_type?: string
  suspicious_report?: boolean
  description_matches_category?: boolean
  description_matches_difficulty?: boolean
  likely_temporary?: boolean
}

/** Error as thrown by lib/storage: an Error with an optional HTTP status. */
interface AdminRequestError {
  status?: number
  message?: string
}

// Mirrors App.jsx: the saved preference wins, and the OS setting is only
// consulted while nothing has been chosen yet. Both pages read one key, so the
// theme follows the operator from the map to the moderation screen.
function readPreference(key: string, fallback: string | null): string | null {
  try { return localStorage.getItem(key) ?? fallback } catch { return fallback }
}

function writePreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Ignore unavailable storage. */ }
}

// Jev answers are advisory signals for a human reviewer, never an automatic verdict.
function readAnalysis(raw: unknown): AnalysisData | null {
  if (!raw) return null
  try { return (typeof raw === 'string' ? JSON.parse(raw) : raw) as AnalysisData } catch { return null }
}

function AnalysisNote({ raw }: { raw: unknown }) {
  const analysis = readAnalysis(raw)
  if (!analysis) return null
  // ?? '' is type-only: indexing with undefined and with '' both yield undefined.
  const hazard = HAZARDS[analysis.hazard_type ?? '']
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
  // No token, and none left behind by the old screen: the session is an
  // HttpOnly cookie the Worker set, so this component only learns whether a
  // request was still authorised.
  const [flags, setFlags] = useState<FlaggedReport[]>([]), [loading, setLoading] = useState(false), [error, setError] = useState('')
  // Nothing has been fetched yet is not the same as fetched and found nothing,
  // so the empty state has to remember whether a load has completed.
  const [loaded, setLoaded] = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [darkMode, setDarkMode] = useState(() => readPreference('cycload_theme', null) === 'dark' || (readPreference('cycload_theme', null) === null && matchMedia('(prefers-color-scheme: dark)').matches))
  // Same placement as App.jsx: tokens on <html> so body inherits them too.
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', darkMode ? '#0a0a0a' : '#f5f5f5')
  }, [darkMode])

  function toggleTheme() { setDarkMode((current) => { writePreference('cycload_theme', current ? 'light' : 'dark'); return !current }) }

  // A 401 is not an error to retry: the cookie has expired (or the address was
  // removed from ADMIN_EMAIL), so the only way forward is logging in again.
  function reportFailure(e: unknown) {
    // Call-site cast: the lib throws plain Errors (with .status attached for
    // HTTP failures); catch variables are unknown under strict.
    const err = e as AdminRequestError
    if (err.status === 401) setSessionExpired(true)
    else setError(err.message ?? '')
  }

  async function load() {
    if (!isApiConfigured) return
    setLoading(true); setError('')
    try { setFlags(await getFlaggedReports()); setLoaded(true); setSessionExpired(false) }
    catch (e) { reportFailure(e) }
    finally { setLoading(false) }
  }

  // The page itself is only served to a valid session, so opening it is the
  // whole login: loading on mount is what the token prompt used to require.
  useEffect(() => { load() }, [])

  async function moderate(reportId: string, action: string) {
    if (action === 'delete' && !window.confirm('この投稿を完全に削除しますか？')) return
    setError('')
    try { await moderateReport(reportId, action); setFlags((current) => current.filter((flag) => flag.report_id !== reportId)) }
    catch (e) { reportFailure(e) }
  }

  async function signOut() {
    try { await logoutAdmin() } catch { /* An expired or already-cleared cookie is the same end state. */ }
    // Reloading /admin is the check itself: without the cookie the Worker
    // answers 403, so the moderation UI cannot linger on screen.
    window.location.assign('/admin/')
  }

  return <main className="admin-page">
    <header className="admin-header"><div><h1>Cycload 管理</h1><p>虚偽・不適切な投稿の確認</p></div><div className="admin-header-actions"><button className="theme-toggle" onClick={toggleTheme} aria-pressed={darkMode} title={darkMode ? 'ライトモードにする' : 'ダークモードにする'}>{darkMode ? 'ライト' : 'ダーク'}</button><button className="admin-logout" onClick={signOut}>ログアウト</button><a href="../">地図へ戻る</a></div></header>
    {!isApiConfigured && <p className="admin-notice">管理画面には VITE_API_ENDPOINT の設定が必要です。</p>}
    <section className="admin-login">
      {sessionExpired
        ? <div className="admin-login-row"><p>セッションの有効時間が切れました。もう一度ログインしてください。</p>{isApiConfigured && <a className="admin-login-link" href={getAdminLoginUrl()}>ログイン画面へ</a>}</div>
        : <div className="admin-login-row"><p>{`未処理の通報 ${loaded ? `${flags.length}件` : '—'}`}</p><button onClick={load} disabled={loading || !isApiConfigured}>{loading ? '読込中…' : '再読み込み'}</button></div>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
    <section className="admin-list" aria-live="polite">
      {!loading && !sessionExpired && flags.length === 0 && <p className="admin-empty">{loaded ? '読み込みました。現在、未処理の通報はありません。' : '通報を読み込むと、未処理の項目がここに表示されます。'}</p>}
      {!sessionExpired && flags.map((flag) => <article className="admin-card" key={flag.flag_id}>
        {/* ?? '' is type-only: indexing with undefined and with '' both yield undefined. */}
        <div className="admin-card-head"><strong>{LABELS[flag.report_type ?? ''] || flag.report_type}</strong><span>{new Date(flag.flagged_at).toLocaleString('ja-JP')}</span></div>
        <h2>{flag.title || (flag.report_type === 'road' ? '道路情報' : '名称なし')}</h2>
        <p><b>通報理由:</b> {flag.reason}</p>{flag.description&&<p>{flag.description}</p>}<AnalysisNote raw={flag.analysis}/>
        <p className="admin-coords">{Number(flag.lat).toFixed(5)}, {Number(flag.lng).toFixed(5)}</p>
        <div className="admin-actions"><button onClick={() => moderate(flag.report_id, 'keep')}>公開を維持</button><button onClick={() => moderate(flag.report_id, 'hide')}>非表示</button><button className="danger" onClick={() => moderate(flag.report_id, 'delete')}>削除</button></div>
      </article>)}
    </section>
    <footer className="admin-footer"><p>© 2026 Yuta Fujiwara · <a href="https://branchead.com/" rel="noopener">branchead.com ↗</a></p></footer>
  </main>
}
