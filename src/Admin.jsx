import { useState } from 'react'
import { getFlaggedReports, moderateReport, isApiConfigured } from './lib/storage.js'

const LABELS = { road: '道路', information: '便利情報' }

export default function Admin() {
  const [token, setToken] = useState(() => sessionStorage.getItem('cycload_admin_token') || '')
  const [flags, setFlags] = useState([]), [loading, setLoading] = useState(false), [error, setError] = useState('')

  async function load() {
    setLoading(true); setError('')
    try { const data = await getFlaggedReports(token); sessionStorage.setItem('cycload_admin_token', token); setFlags(data) }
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
    <header className="admin-header"><div><h1>Cycload 管理</h1><p>虚偽・不適切な投稿の確認</p></div><a href="../">地図へ戻る</a></header>
    {!isApiConfigured && <p className="admin-notice">管理画面には VITE_API_ENDPOINT の設定が必要です。</p>}
    <section className="admin-login"><label htmlFor="admin-token">管理者トークン</label><div><input id="admin-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="current-password"/><button onClick={load} disabled={!token || loading || !isApiConfigured}>{loading ? '読込中…' : '通報を読み込む'}</button></div>{error&&<p className="form-error">{error}</p>}</section>
    <section className="admin-list" aria-live="polite">
      {!loading && flags.length === 0 && <p className="admin-empty">通報を読み込むと、未処理の項目がここに表示されます。</p>}
      {flags.map((flag) => <article className="admin-card" key={flag.flag_id}>
        <div className="admin-card-head"><strong>{LABELS[flag.report_type] || flag.report_type}</strong><span>{new Date(flag.flagged_at).toLocaleString('ja-JP')}</span></div>
        <h2>{flag.title || (flag.report_type === 'road' ? '道路情報' : '名称なし')}</h2>
        <p><b>通報理由:</b> {flag.reason}</p>{flag.description&&<p>{flag.description}</p>}{flag.photo_url&&<img src={flag.photo_url} alt="通報対象の投稿写真"/>}
        <p className="admin-coords">{Number(flag.lat).toFixed(5)}, {Number(flag.lng).toFixed(5)}</p>
        <div className="admin-actions"><button onClick={() => moderate(flag.report_id, 'keep')}>公開を維持</button><button onClick={() => moderate(flag.report_id, 'hide')}>非表示</button><button className="danger" onClick={() => moderate(flag.report_id, 'delete')}>削除</button></div>
      </article>)}
    </section>
  </main>
}
