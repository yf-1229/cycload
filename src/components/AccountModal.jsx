import { useEffect, useRef, useState } from 'react'
import HCaptcha from '@hcaptcha/react-hcaptcha'
import { deleteAccount, getGoogleLoginUrl, getMyReports, logout, requestEmailCode, verifyEmailCode } from '../lib/storage.js'
import { INFORMATION_CATEGORIES, ROAD_CATEGORIES } from '../lib/categories.js'
import { difficultyInfo } from '../lib/difficulty.js'

const statusLabel = { published: '公開中', review: '確認中', hidden: '非公開' }

export default function AccountModal({ user, initialError, onAuthenticated, onLogout, onClose }) {
  const [purpose, setPurpose] = useState('login')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [captcha, setCaptcha] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(initialError || '')
  const [reports, setReports] = useState([])
  const captchaRef = useRef()
  const siteKey = import.meta.env.VITE_HCAPTCHA_SITE_KEY

  useEffect(() => {
    if (!user) return
    getMyReports().then(setReports).catch((value) => setError(value.message))
  }, [user])

  function switchPurpose(next) {
    setPurpose(next); setCodeSent(false); setCode(''); setCaptcha(''); setError(''); captchaRef.current?.resetCaptcha()
  }

  async function sendCode(event) {
    event.preventDefault(); setError('')
    if (purpose === 'signup' && (!siteKey || !captcha)) { setError('hCaptcha 認証を完了してください。'); return }
    setBusy(true)
    try { await requestEmailCode(email, purpose, captcha); setCodeSent(true) }
    catch (value) { setError(value.message); captchaRef.current?.resetCaptcha(); setCaptcha('') }
    finally { setBusy(false) }
  }

  async function verify(event) {
    event.preventDefault(); setBusy(true); setError('')
    try { onAuthenticated(await verifyEmailCode(email, purpose, code)); onClose() }
    catch (value) { setError(value.message) }
    finally { setBusy(false) }
  }

  async function signOut() {
    setBusy(true)
    try { await logout(); onLogout(); onClose() }
    catch (value) { setError(value.message); setBusy(false) }
  }

  async function removeAccount() {
    if (!window.confirm('アカウントと、あなたの投稿をすべて削除します。元に戻せません。続けますか？')) return
    setBusy(true); setError('')
    try { await deleteAccount(); onLogout(); onClose() }
    catch (value) { setError(value.message); setBusy(false) }
  }

  return <div className="modal-overlay" onClick={(event) => event.target === event.currentTarget && onClose()}><div className="modal account-modal" role="dialog" aria-modal="true" aria-labelledby="account-title">
    <button className="account-close" onClick={onClose} aria-label="閉じる">×</button>
    <h2 id="account-title">{user ? 'アカウント' : 'ログイン'}</h2>
    {user ? <>
      <p className="account-email">{user.display_name}<small>{user.email}</small></p>
      <h3>あなたの投稿 <span>{reports.length}件</span></h3>
      <div className="account-reports">{reports.length ? reports.map((report) => {
        const category = (report.report_type === 'information' ? INFORMATION_CATEGORIES : ROAD_CATEGORIES)[report.category]
        return <article key={report.id}>
          <div><strong>{report.report_type === 'information' ? report.title || category || '便利情報' : difficultyInfo(report.difficulty).label}</strong><span>{statusLabel[report.moderation_status] || report.moderation_status}</span></div>
          {category && <small>{category}</small>}
          {report.description && <p>{report.description}</p>}
          <time>{new Date(report.created_at).toLocaleString('ja-JP')}</time>
        </article>
      }) : <p className="account-empty">まだ投稿はありません。</p>}</div>
      <p className="account-legacy">アカウント作成前の匿名投稿は表示されません。</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="account-footer"><button className="btn btn-secondary" onClick={signOut} disabled={busy}>ログアウト</button><button className="account-delete" onClick={removeAccount} disabled={busy}>アカウントを削除</button></div>
    </> : <>
      <button className="google-login" onClick={() => { window.location.href = getGoogleLoginUrl() }}>Googleでログイン</button>
      <div className="account-divider"><span>またはメール</span></div>
      <div className="account-tabs" role="tablist"><button className={purpose === 'login' ? 'active' : ''} onClick={() => switchPurpose('login')}>ログイン</button><button className={purpose === 'signup' ? 'active' : ''} onClick={() => switchPurpose('signup')}>新規登録</button></div>
      {!codeSent ? <form onSubmit={sendCode}>
        <label className="field-label" htmlFor="auth-email">メールアドレス</label><input id="auth-email" className="field" type="email" autoComplete="email" required maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} />
        {purpose === 'signup' && <div className="captcha"><label className="field-label">hCaptcha 認証</label>{siteKey ? <HCaptcha ref={captchaRef} sitekey={siteKey} onVerify={setCaptcha} onExpire={() => setCaptcha('')} /> : <p className="form-error">サイトキーが未設定です。</p>}</div>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-primary account-submit" disabled={busy}>{busy ? '送信中…' : '確認コードを送る'}</button>
      </form> : <form onSubmit={verify}>
        <p className="auth-help">{email} に送った6桁のコードを入力してください。</p>
        <label className="field-label" htmlFor="auth-code">確認コード</label><input id="auth-code" className="field auth-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength="6" required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-primary account-submit" disabled={busy}>{busy ? '確認中…' : purpose === 'signup' ? 'アカウントを作成' : 'ログイン'}</button>
        <button type="button" className="account-back" onClick={() => setCodeSent(false)}>メールアドレスを変更</button>
      </form>}
    </>}
  </div></div>
}
