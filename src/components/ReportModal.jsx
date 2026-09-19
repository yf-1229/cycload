import { useState, useRef } from 'react'
import HCaptcha from '@hcaptcha/react-hcaptcha'
import { DIFFICULTY_LEVELS } from '../lib/difficulty.js'

const CATEGORIES = { promenade: '遊歩道', bicycle_parking: '駐輪場', repair: '修理・空気入れ', water: '給水', toilet: 'トイレ', other: 'その他' }

export default function ReportModal({ reportType, location, endLocation, onSubmit, onCancel, demoMode }) {
  const [difficulty, setDifficulty] = useState(0), [category, setCategory] = useState('bicycle_parking')
  const [title, setTitle] = useState(''), [description, setDescription] = useState('')
  const [token, setToken] = useState(''), [submitting, setSubmitting] = useState(false), [error, setError] = useState(null)
  const captchaRef = useRef()
  const siteKey = import.meta.env.VITE_HCAPTCHA_SITE_KEY
  async function submit() { setError(null); if(!demoMode && (!siteKey||!token)){setError('hCaptcha 認証を完了してください。');return} setSubmitting(true); try { await onSubmit({ difficulty, hcaptchaToken:token, reportType, category:reportType==='information'?category:null, title:reportType==='information'?title.trim():null, description:description.trim() }) } catch(e){setError(e.message||'送信に失敗しました。');setSubmitting(false);captchaRef.current?.resetCaptcha()} }
  const isInfo=reportType==='information'
  return <div className="modal-overlay" onClick={e=>e.target===e.currentTarget&&onCancel()}><div className="modal">
    <h2>{isInfo?'💡 便利情報を投稿':'📍 道路を報告'}</h2><p className="location-info">地点: {location.lat.toFixed(6)}, {location.lng.toFixed(6)}{!isInfo&&endLocation&&<> → {endLocation.lat.toFixed(6)}, {endLocation.lng.toFixed(6)}</>}</p>
    {isInfo && <><label className="field-label">種類</label><select className="field" value={category} onChange={e=>setCategory(e.target.value)}>{Object.entries(CATEGORIES).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select><label className="field-label">名称（任意）</label><input className="field" maxLength="80" value={title} onChange={e=>setTitle(e.target.value)} placeholder="例：駅前屋根付き駐輪場"/></>}
    <label className="field-label">補足（任意）</label><textarea className="field" maxLength="500" value={description} onChange={e=>setDescription(e.target.value)} placeholder="利用時間、路面の状態など" />
    <p className="domestic-note">日本国内のネットワークから投稿できます。端末の位置情報は使いません。</p>
    {!isInfo&&<div className="difficulty-section"><label>通りにくさ</label><div className="difficulty-options">{DIFFICULTY_LEVELS.map((level)=><button key={level.value} className={difficulty===level.value?'difficulty-option selected':'difficulty-option'} style={{'--difficulty-color':level.color}} onClick={()=>setDifficulty(level.value)} aria-pressed={difficulty===level.value}><strong>{level.label}</strong><small>{level.description}</small></button>)}</div></div>}
    {!demoMode&&<div className="captcha"><label className="field-label">hCaptcha 認証</label>{siteKey?<HCaptcha ref={captchaRef} sitekey={siteKey} onVerify={setToken} onExpire={()=>setToken('')}/>:<p>サイトキーが未設定です。</p>}</div>}
    {error&&<p className="form-error">{error}</p>}<div className="btn-row"><button className="btn btn-secondary" onClick={onCancel} disabled={submitting}>キャンセル</button><button className="btn btn-primary" onClick={submit} disabled={submitting}>{submitting?'投稿中…':'投稿する'}</button></div>
  </div></div>
}
