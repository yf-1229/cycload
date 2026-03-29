import { useState, useRef, useEffect } from 'react'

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
  if (d <= 3) return '#e6ac00'
  if (d <= 6) return '#cc5200'
  return '#c0392b'
}

export default function ReportModal({ location, onSubmit, onCancel }) {
  const [photo, setPhoto] = useState(null)
  const [photoPreview, setPhotoPreview] = useState(null)
  const [difficulty, setDifficulty] = useState(5)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const fileInputRef = useRef()
  const previewUrlRef = useRef(null)

  // Revoke the object URL on unmount or when replaced to avoid memory leaks
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    }
  }, [])

  function handlePhotoChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setPhoto(file)
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    const url = URL.createObjectURL(file)
    previewUrlRef.current = url
    setPhotoPreview(url)
  }

  async function handleSubmit() {
    setSubmitting(true)
    setError(null)
    try {
      await onSubmit({ photo, difficulty })
    } catch (err) {
      setError('送信に失敗しました。もう一度お試しください。')
      setSubmitting(false)
    }
  }

  const color = difficultyColor(difficulty)

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal">
        <h2>📍 道路を報告する</h2>
        <p className="location-info">
          緯度 {location.lat.toFixed(6)}、経度 {location.lng.toFixed(6)}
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
              <div style={{ fontSize: '0.72rem', color: '#aaa' }}>
                タップして写真を追加
              </div>
            </div>
          )}
        </div>

        {/* Difficulty */}
        <div className="difficulty-section">
          <label>通りにくい度</label>
          <div className="difficulty-display">
            <div className="difficulty-badge" style={{ background: color }}>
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
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: '#888', marginTop: 2 }}>
            <span>1（少し不便）</span>
            <span>10（通行不可）</span>
          </div>
        </div>

        {error && (
          <p style={{ color: '#c0392b', fontSize: '0.82rem', marginTop: 10 }}>{error}</p>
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
