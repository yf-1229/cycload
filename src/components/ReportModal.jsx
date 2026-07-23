import { useState, useRef, useEffect } from 'react'
import HCaptcha from '@hcaptcha/react-hcaptcha'
import { verifyRoadPhoto } from '../lib/photoVerification.js'

const DIFFICULTY_LABELS = {
  1: 'ほぼ問題なし',
  2: 'わずかに不便',
  3: 'やや通りにくい',
  4: '少し難しい',
  5: '中程度',
  6: 'かなり難しい',
  7: '通行困難',
  8: '非常に困難',
  9: 'ほぼ通行不可',
  10: '完全に通行不可',
}

function difficultyColor(d) {
  if (d <= 3) return '#d9d9d9'
  if (d <= 6) return '#8c8c8c'
  return '#1f1f1f'
}

export default function ReportModal({ startLocation, endLocation, onSubmit, onCancel }) {
  const [photo, setPhoto] = useState(null)
  const [photoPreview, setPhotoPreview] = useState(null)
  const [photoCheckStatus, setPhotoCheckStatus] = useState('idle')
  const [photoCheckMessage, setPhotoCheckMessage] = useState('')
  const [photoCheckConfidence, setPhotoCheckConfidence] = useState(null)
  const [difficulty, setDifficulty] = useState(5)
  const [hcaptchaToken, setHcaptchaToken] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const fileInputRef = useRef()
  const previewUrlRef = useRef(null)
  const hcaptchaRef = useRef(null)
  const hcaptchaSiteKey = import.meta.env.VITE_HCAPTCHA_SITE_KEY

  // Revoke the object URL on unmount or when replaced to avoid memory leaks
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    }
  }, [])

  async function handlePhotoChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setError(null)
    setPhoto(file)
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    const url = URL.createObjectURL(file)
    previewUrlRef.current = url
    setPhotoPreview(url)
    setPhotoCheckStatus('checking')
    setPhotoCheckMessage('写真を判定中…')
    setPhotoCheckConfidence(null)
    const result = await verifyRoadPhoto(file)
    setPhotoCheckStatus(result.status)
    setPhotoCheckMessage(result.message)
    setPhotoCheckConfidence(result.confidence ?? null)
    if (result.status === 'rejected') {
      setPhoto(null)
      setPhotoPreview(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function handleSubmit() {
    if (!hcaptchaSiteKey) {
      setError('hCaptcha のサイトキーが未設定です。')
      return
    }
    if (!hcaptchaToken) {
      setError('hCaptcha 認証を完了してください。')
      return
    }
    if (photo && ['checking', 'rejected', 'error'].includes(photoCheckStatus)) {
      setError('写真の判定が完了していません。')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await onSubmit({ photo, difficulty, hcaptchaToken })
    } catch (err) {
      console.error('送信エラー:', err)
      setError(err.message || '送信に失敗しました。もう一度お試しください。')
      hcaptchaRef.current?.resetCaptcha()
      setHcaptchaToken('')
      setSubmitting(false)
    }
  }

  const color = difficultyColor(difficulty)

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal">
        <h2>📍 道路を報告する</h2>
        <p className="location-info">
          始点: 緯度 {startLocation.lat.toFixed(6)}、経度 {startLocation.lng.toFixed(6)}
          <br />
          終点: 緯度 {endLocation.lat.toFixed(6)}、経度 {endLocation.lng.toFixed(6)}
        </p>

        {/* Photo upload */}
        <div
          className="photo-upload"
          onClick={() => fileInputRef.current?.click()}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handlePhotoChange}
            tabIndex={-1}
          />
          {photoPreview ? (
            <img src={photoPreview} alt="プレビュー" className="photo-preview" />
          ) : (
            <div className="photo-placeholder">
              <span>📷</span>
              <div>写真を選択（任意）</div>
              <div style={{ fontSize: '0.72rem', color: '#666' }}>
                タップして写真を追加
              </div>
            </div>
          )}
        </div>
        {photoCheckStatus !== 'idle' && (
          <div className={`photo-check ${photoCheckStatus}`}>
            <span>{photoCheckMessage}</span>
            {photoCheckConfidence && (
              <span className="photo-check-confidence">信頼度: {photoCheckConfidence}</span>
            )}
          </div>
        )}

        {/* Difficulty */}
        <div className="difficulty-section">
          <label>通りにくい度</label>
          <div className="difficulty-display">
            <div
              className="difficulty-badge"
              style={{ background: color, color: difficulty <= 3 ? '#111' : '#fff' }}
            >
              {difficulty}
            </div>
            <div className="difficulty-label">{DIFFICULTY_LABELS[difficulty]}</div>
          </div>
          <input
            type="range"
            min={1}
            max={10}
            value={difficulty}
            onChange={(e) => setDifficulty(Number(e.target.value))}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: '#666', marginTop: 2 }}>
            <span>1（少し不便）</span>
            <span>10（通行不可）</span>
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <label style={{ display: 'block', fontWeight: 600, marginBottom: 6 }}>
            hCaptcha 認証
          </label>
          {hcaptchaSiteKey ? (
            <HCaptcha
              ref={hcaptchaRef}
              sitekey={hcaptchaSiteKey}
              onVerify={(token) => {
                setHcaptchaToken(token)
                setError(null)
              }}
              onExpire={() => setHcaptchaToken('')}
              onError={() => {
                setHcaptchaToken('')
                setError('hCaptcha の読み込みに失敗しました。')
              }}
            />
          ) : (
            <p style={{ color: '#111', fontSize: '0.82rem', margin: 0 }}>
              VITE_HCAPTCHA_SITE_KEY を設定してください。
            </p>
          )}
        </div>

        {error && (
          <p style={{ color: '#111', fontSize: '0.82rem', marginTop: 10 }}>{error}</p>
        )}

        <div className="btn-row">
          <button className="btn btn-secondary" onClick={onCancel} disabled={submitting}>
            キャンセル
          </button>
          <button
            className="btn btn-primary"
            onClick={handleSubmit}
            disabled={submitting}
          >
            {submitting ? '投稿中…' : '投稿する'}
          </button>
        </div>
      </div>
    </div>
  )
}
