const photoCheckEndpoint = import.meta.env.VITE_PHOTO_CHECK_ENDPOINT || ''

function formatConfidence(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) return null
  const percent = Math.round(value * 100)
  return `${percent}%`
}

function resolveIsRoad(result) {
  if (typeof result?.isRoad === 'boolean') return result.isRoad
  if (typeof result?.is_road === 'boolean') return result.is_road
  if (typeof result?.is_road_scene === 'boolean') return result.is_road_scene
  if (typeof result?.label === 'string') {
    return result.label.toLowerCase().includes('road')
  }
  return null
}

export async function verifyRoadPhoto(file) {
  if (!file) {
    return { status: 'idle', message: '' }
  }

  if (file.size > 5 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    return {
      status: 'rejected',
      message: 'JPEG、PNG、WebP形式で5MB以下の写真のみ使用できます。',
    }
  }

  if (!photoCheckEndpoint) {
    return {
      status: 'skipped',
      message: '写真判定APIが未設定のためスキップしました。',
    }
  }

  try {
    const formData = new FormData()
    formData.append('file', file)
    const response = await fetch(photoCheckEndpoint, {
      method: 'POST',
      body: formData,
    })
    if (!response.ok) {
      return { status: 'error', message: '写真判定APIに失敗しました。' }
    }
    const result = await response.json()
    const isRoad = resolveIsRoad(result)
    const confidence = formatConfidence(result?.confidence)
    if (isRoad === false) {
      return {
        status: 'rejected',
        message: '道路の風景ではない可能性があります。',
        confidence,
      }
    }
    if (isRoad === true) {
      return {
        status: 'approved',
        message: '道路の風景として確認しました。',
        confidence,
      }
    }
    return { status: 'error', message: '写真判定結果を取得できませんでした。' }
  } catch (err) {
    console.error('写真判定に失敗しました:', err)
    return { status: 'error', message: '写真判定に失敗しました。' }
  }
}
