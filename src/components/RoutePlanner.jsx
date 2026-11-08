import { useEffect, useRef, useState } from 'react'
import { MAX_ROUTE_PLANNER_POINTS } from '../lib/distance.js'
import { distanceLabel } from '../lib/routeLimits.js'
import { ROUTE_PREFERENCES, arterialLabel } from '../lib/routeScoring.js'
import { PACE_PROFILES, estimateSeconds, formatDuration, paceKmh } from '../lib/pace.js'
import { decimateToPlannerPoints, parseGpxPoints } from '../lib/gpx.js'
import { encodeRoutePoints } from '../lib/routeShare.js'
import { difficultyInfo, DIFFICULTY_LEVELS } from '../lib/difficulty.js'

// Each hint is its own polite live region instead of the whole sheet being one:
// the point count, the point list and the buttons change on every tap, so a
// sheet-wide region would re-announce all of them with every status change.
// They stay direct children of the section so the sheet's own spacing rules
// keep applying.
function StatusHint({ children }) {
  return <p className="route-compact-hint" role="status" aria-live="polite">{children}</p>
}

// An imported track arrives as hundreds of dense points; the planner works in
// waypoints (<=50, <=1km apart), so the file is thinned before it reaches App.
// Reading and parsing stay here, state stays in App.
async function readImportFile(file) {
  const text = await file.text()
  return decimateToPlannerPoints(parseGpxPoints(text))
}

export default function RoutePlanner({ points, route, routeStatus, notice, complete, preference = 'recommended', alternatives = [], alternativesStatus = 'idle', onPreferenceChange, onFetchAlternatives, onSelectAlternative, onUndo, onRemove, onFinish, onResume, onReset, onCancel, onDownload, onShare, onCopyLink, onImportPoints, onImportError, routeReports = [], paintMode, onPaintModeChange }) {
  const count = points.length
  const atLimit = count >= MAX_ROUTE_PLANNER_POINTS
  const canPropose = count === 2 && !complete
  const [pace, setPace] = useState('normal')
  const [importing, setImporting] = useState(false)
  const [navNote, setNavNote] = useState(null)
  const navNoteTimer = useRef(null)
  const fileInput = useRef(null)
  useEffect(() => () => { if (navNoteTimer.current) clearTimeout(navNoteTimer.current) }, [])
  const duration = count > 1 ? formatDuration(estimateSeconds(route.distance, paceKmh(pace))) : null
  const preferenceLabel = ROUTE_PREFERENCES.find((option) => option.value === preference)?.label ?? ''
  // The breakdown uses the same difficulty labels and colors as the map
  // legend, decided through the same difficultyInfo() the popups use; a route
  // with no overlapping reports says so instead of hiding the section.
  const routeReportCounts = complete
    ? DIFFICULTY_LEVELS
      .map((level) => ({ level, count: routeReports.filter((report) => difficultyInfo(report.average_difficulty ?? report.difficulty).value === level.value).length }))
      .filter(({ count }) => count > 0)
    : []
  async function handleImportFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImporting(true)
    try {
      onImportPoints(await readImportFile(file))
    } catch (error) {
      onImportError(error?.message || 'GPXファイルを読み込めませんでした')
    } finally {
      setImporting(false)
    }
  }
  // Handoff to the Android app: the waypoint list travels in the same
  // `points=lat,lng;…` format as the web share link, so one decoder serves both
  // entry points (cycload://route and https://…?route=). A failed scheme open
  // raises no exception in most browsers, so the visibility check is what tells
  // "an app took the foreground" from "nothing happened".
  function handleOpenApp() {
    setNavNote(null)
    try {
      location.href = `cycload://route?points=${encodeRoutePoints(points)}`
    } catch {
      setNavNote('アプリを開けませんでした。共有リンクでもルートを渡せます。')
      return
    }
    if (navNoteTimer.current) clearTimeout(navNoteTimer.current)
    navNoteTimer.current = setTimeout(() => {
      navNoteTimer.current = null
      if (!document.hidden) setNavNote('アプリが開かない場合は、Androidアプリをインストールしてください。')
    }, 1500)
  }
  // `complete` marks the finished-route confirmation, which needs the full map
  // height, against the in-progress planner, which must leave map visible.
  return <section className={`route-planner${complete ? ' complete' : ''}`}>
    <button className="route-planner-close" onClick={onCancel} aria-label="ルート作成を閉じる"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
    <h2>{complete ? '作成したルート' : 'ルートを手動で描く'}</h2>
    {(complete || count === 0) && <p className="route-step">{complete ? '指定した点を道路に沿った線で結んだルートです。通行規制は現地で確認してください。' : '地図をタップして点を順に置くと、点を道路に沿った線で結びます。点と点の間隔は1km以内です。'}</p>}
    {!complete && count > 0 && !atLimit && <StatusHint>点を追加・ドラッグで修正</StatusHint>}
    {!complete && routeStatus === 'loading' && <StatusHint>道路に沿った線を計算中…</StatusHint>}
    {!complete && routeStatus === 'fallback' && <StatusHint>経路検索に接続できないため、いまは直線で表示しています。</StatusHint>}
    {!complete && routeStatus === 'too-long' && <StatusHint>点と点の間隔は1kmまでです。もっと近くに置いてください。</StatusHint>}
    {!complete && notice && <StatusHint>{notice}</StatusHint>}
    {!complete && atLimit && <StatusHint>これ以上点は置けません。ルートを完成するか、点数を減らしてください。</StatusHint>}
    {count > 0 && <>
      <div className="route-stats"><strong>{count}点</strong>{count > 1 && <span>線の長さ {distanceLabel(route.distance)}</span>}{count > 1 && <span>推定 {duration}</span>}{!complete && <span>上限 {MAX_ROUTE_PLANNER_POINTS}点</span>}</div>
      {count > 1 && <label className="route-pace">ペース<select value={pace} onChange={(event) => setPace(event.target.value)} aria-label="走行ペース">{PACE_PROFILES.map((option) => <option key={option.value} value={option.value}>{option.label}（{option.kmh}km/h）</option>)}</select></label>}
      {count > 1 && <details className="route-point-details">
        <summary>{complete ? 'ポイント一覧を確認' : 'ポイント一覧・削除'}</summary>
        <ol className="route-point-list" aria-label="指定したポイント">
          {points.map((_, index) => <li key={index}>
            <span className="route-point-number">{index + 1}</span>
            <span>{index === 0 ? '出発地点' : index === count - 1 ? '終点' : '経由点'}</span>
            {!complete && <button onClick={() => onRemove(index)} aria-label={`ポイント${index + 1}を削除`}>削除</button>}
          </li>)}
        </ol>
      </details>}
    </>}
    {!complete && <>
      {/* Rare actions live behind one disclosure so the drawing sheet stays
          short: the summary still names the current preference and the import,
          and the fetch button with its results stays outside and visible. */}
      <div className="route-edit-actions">
        <button className={paintMode === 'pen' ? 'active' : ''} onClick={() => onPaintModeChange?.(paintMode === 'pen' ? null : 'pen')} aria-pressed={paintMode === 'pen'}>ペン</button>
        <button className={paintMode === 'eraser' ? 'active' : ''} onClick={() => onPaintModeChange?.(paintMode === 'eraser' ? null : 'eraser')} aria-pressed={paintMode === 'eraser'}>消しゴム</button>
      </div>
      <details className="route-collapsible">
        <summary>{canPropose ? `ルートの好み（${preferenceLabel}）・GPX取込` : 'GPX取込'}</summary>
        {canPropose && <fieldset className="route-preference">
          <legend>ルートの好み</legend>
          {ROUTE_PREFERENCES.map((option) => <label key={option.value} className="route-preference-option">
            <input type="radio" name="route-preference" value={option.value} checked={preference === option.value} onChange={() => onPreferenceChange?.(option.value)} />
            <span><strong>{option.label}</strong><small>{option.description}</small></span>
          </label>)}
        </fieldset>}
        <button className="route-text-button" onClick={() => fileInput.current?.click()} disabled={importing}>{importing ? 'GPXを読み込み中…' : 'GPXを読み込む'}</button>
        <input ref={fileInput} type="file" accept=".gpx,application/gpx+xml" className="route-file-input" hidden tabIndex={-1} onChange={handleImportFile} aria-hidden="true" />
      </details>
    </>}
    {!complete && canPropose && <>
      <button className="route-secondary" onClick={onFetchAlternatives} disabled={alternativesStatus === 'loading'}>{alternativesStatus === 'loading' ? '別ルートを検索中…' : alternatives.length > 0 ? '別ルートを再検索' : '別ルートも見る（2案）'}</button>
      {alternativesStatus === 'error' && <StatusHint>別ルートを取得できませんでした。少し待って再試行してください。</StatusHint>}
      {alternativesStatus === 'ready' && alternatives.length > 0 && <div className="route-alternatives">
        <p className="route-compact-hint">1回の検索で2案を取得しています。大通り率は番号付き道路（国道・県道など）の割合から推定し、不明時は「不明」と表示します。</p>
        <ol className="route-alternative-list" aria-label="ルート候補">
          {alternatives.map((candidate) => <li key={candidate.rank} className="route-alternative">
            <div className="route-alternative-head">
              {candidate.rank === 0 && <strong className="route-recommended">おすすめ</strong>}
              <span>候補{candidate.rank + 1}</span>
              <span>距離 {distanceLabel(candidate.distance)}</span>
              <span>大通り率 {arterialLabel(candidate.arterialRatio)}</span>
            </div>
            <p className="route-alternative-reason" role="status">{candidate.reason}</p>
            {candidate.hasClosedOverlap && <p className="route-alternative-warn">「通れない」報告と重なるため、選好に関わらず後順位にしています。</p>}
            <button onClick={() => onSelectAlternative?.(candidate.rank)}>この線で表示</button>
          </li>)}
        </ol>
      </div>}
    </>}
    {!complete ? <>
      <div className="route-edit-actions">
        <button onClick={onUndo} disabled={count === 0}>最後の点を戻す</button>
        <button onClick={onReset} disabled={count === 0}>すべて消す</button>
      </div>
      <button className="route-primary" onClick={onFinish} disabled={count < 2 || !['ready', 'fallback'].includes(routeStatus)}>ルートを完成</button>
    </> : <>
      {routeReportCounts.length > 0
        ? <div className="route-stats" aria-label="経路上の報告"><strong>経路上の報告 {routeReports.length}件</strong>{routeReportCounts.map(({ level, count }) => <span key={level.value}><span className="legend-dot" style={{ background: level.color }} aria-hidden="true" />{level.label} {count}</span>)}</div>
        : <div className="route-stats" aria-label="経路上の報告"><strong>経路上の報告 なし</strong></div>}
      <p className="route-compact-hint">経路上の報告は表示中の地図範囲で判定しています。「アプリでナビ」では、報告を避けた経路に計算し直します。</p>
      <button className="route-primary" onClick={handleOpenApp}>アプリでナビ</button>
      {navNote && <StatusHint>{navNote}</StatusHint>}
      <button className="route-text-button route-download" onClick={onDownload}>GPXを保存</button>
      <button className="route-text-button" onClick={onShare}>共有する</button>
      <button className="route-text-button" onClick={onCopyLink}>リンクをコピー</button>
      <button className="route-text-button" onClick={onResume}>編集を続ける</button>
    </>}
  </section>
}
