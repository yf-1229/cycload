import { useState, useRef } from 'react'
import HCaptcha from '@hcaptcha/react-hcaptcha'
import { DIFFICULTY_LEVELS } from '../lib/difficulty.js'
import { INFORMATION_CATEGORIES, ROAD_CATEGORIES } from '../lib/categories.js'

export default function ReportModal({ reportType, onSubmit, onCancel, demoMode }) {
  const isInfo = reportType === 'information'
  const [difficulty, setDifficulty] = useState(null), [category, setCategory] = useState(isInfo ? 'bicycle_parking' : '')
  const [title, setTitle] = useState(''), [description, setDescription] = useState('')
  const [token, setToken] = useState(''), [submitting, setSubmitting] = useState(false), [error, setError] = useState(null)
  const captchaRef = useRef()
  const siteKey = import.meta.env.VITE_HCAPTCHA_SITE_KEY
  async function submit() { setError(null); if(!isInfo&&(difficulty===null||!category)){setError('走りにくさと理由を選んでください。');return} if(!demoMode&&(!siteKey||!token)){setError('hCaptcha 認証を完了してください。');return} setSubmitting(true); try { await onSubmit({ difficulty, hcaptchaToken:token, reportType, category, title:isInfo?title.trim():null, description:description.trim() }) } catch(e){setError(e.message||'送信に失敗しました。');setSubmitting(false);captchaRef.current?.resetCaptcha()} }
  return <div className="modal-overlay" onClick={e=>e.target===e.currentTarget&&onCancel()}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="report-modal-title">
    <h2 id="report-modal-title">{isInfo?'💡 便利情報を投稿':'🚲 道路の走りにくさを投稿'}</h2><p className="location-info">{isInfo?'地図で選んだ場所':'地図で選んだ区間'}</p>
    {!isInfo&&<><div className="difficulty-section"><label>走りにくさ <span>必須</span></label><div className="difficulty-options">{DIFFICULTY_LEVELS.map((level)=><button type="button" key={level.value} className={difficulty===level.value?'difficulty-option selected':'difficulty-option'} style={{'--difficulty-color':level.color}} onClick={()=>setDifficulty(level.value)} aria-pressed={difficulty===level.value}><strong>{level.label}</strong><small>{level.description}</small></button>)}</div></div><label className="field-label" htmlFor="road-category">気になる理由 <span>必須</span></label><select id="road-category" className="field" value={category} onChange={e=>setCategory(e.target.value)}><option value="">選んでください</option>{Object.entries(ROAD_CATEGORIES).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></>}
    {isInfo && <><label className="field-label" htmlFor="info-category">種類</label><select id="info-category" className="field" value={category} onChange={e=>setCategory(e.target.value)}>{Object.entries(INFORMATION_CATEGORIES).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select><label className="field-label" htmlFor="info-title">名称（任意）</label><input id="info-title" className="field" maxLength="80" value={title} onChange={e=>setTitle(e.target.value)} placeholder="例：駅前屋根付き駐輪場"/></>}
    <label className="field-label" htmlFor="report-description">補足（任意）</label><textarea id="report-description" className="field" maxLength="500" value={description} onChange={e=>setDescription(e.target.value)} placeholder={isInfo?'利用時間、料金など':'どこが危ないか、時間帯など'} />
    <p className="domestic-note">投稿できるのは日本国内からです。現在地は送信しません。</p>
    {!demoMode&&<div className="captcha"><label className="field-label">hCaptcha 認証</label>{siteKey?<HCaptcha ref={captchaRef} sitekey={siteKey} onVerify={setToken} onExpire={()=>setToken('')}/>:<p>サイトキーが未設定です。</p>}</div>}
    {error&&<p className="form-error" role="alert">{error}</p>}<div className="btn-row"><button className="btn btn-secondary" onClick={onCancel} disabled={submitting}>キャンセル</button><button className="btn btn-primary" onClick={submit} disabled={submitting}>{submitting?'投稿中…':'投稿する'}</button></div>
  </div></div>
}
