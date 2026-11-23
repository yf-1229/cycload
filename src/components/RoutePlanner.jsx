import { useEffect, useRef, useState } from 'react'
import { MAX_ROUTE_PLANNER_POINTS, pathDistanceMeters } from '../lib/distance.js'
import { distanceLabel } from '../lib/routeLimits.js'
import { ROUTE_PREFERENCES, arterialLabel } from '../lib/routeScoring.js'
import { PACE_PROFILES, estimateSeconds, formatDuration, paceKmh } from '../lib/pace.js'
import { decimateToPlannerPoints, parseGpxPoints } from '../lib/gpx.js'
import { encodeRoutePoints } from '../lib/routeShare.js'
import { difficultyInfo, DIFFICULTY_LEVELS } from '../lib/difficulty.js'
import FlowSteps from './FlowSteps.jsx'

// Each hint is its own polite live region instead of the whole sheet being one:
// the point count, the point list and the buttons change on every tap, so a
// sheet-wide region would re-announce all of them with every status change.
// They stay direct children of the section so the sheet's own spacing rules
// keep applying.
function StatusHint({ children }) {
  return <p className="route-compact-hint" role="status" aria-live="polite">{children}</p>
}

// The history row names when a route was saved. Date and time both, because a
// rider who commutes saves two same-day routes and "11/23" twice is not a list.
function recentRouteLabel(createdAt) {
  const date = new Date(createdAt)
  return Number.isNaN(date.getTime())
    ? '保存したルート'
    : date.toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// An imported track arrives as hundreds of dense points; the planner works in
// waypoints (<=50, <=1km apart), so the file is thinned before it reaches App.
// Reading and parsing stay here, state stays in App.
async function readImportFile(file) {
  const text = await file.text()
  return decimateToPlannerPoints(parseGpxPoints(text))
}

export default function RoutePlanner({
  points,
  route,
  routeStatus,
  steps = [],
  notice,
  complete,
  preference = 'recommended',
  alternatives = [],
  alternativesStatus = 'idle',
  summary = { total: 0, blocking: 0, levels: [] },
  detours = [],
  hasDetourPoints = false,
  locating = false,
  recentRoutes = [],
  onRestoreRecent,
  onDeleteRecent,
  onClearRecent,
  onPreferenceChange,
  onFetchAlternatives,
  onSelectAlternative,
  onApplyDetours,
  onUseCurrentLocation,
  onUndo,
  onRemove,
  onFinish,
  onResume,
  onReset,
  onCancel,
  onDownload,
  onShare,
  onCopyLink,
  onImportPoints,
  onImportError,
  routeReports = [],
}) {
  const count = points.length
  const chosen = points.filter((point) => !point.auto).length
  const atLimit = count >= MAX_ROUTE_PLANNER_POINTS
  // Alternatives compare the two points the user chose, so filler waypoints do
  // not disqualify the button the way they would if they counted as points.
  const canPropose = chosen === 2 && !complete
  const routeReady = ['ready', 'fallback'].includes(routeStatus)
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
    <button className="flow-sheet-close" onClick={onCancel} aria-label="ルートを閉じて地図に戻る"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
    {/* The caption labels the task; it no longer counts panels. "02 — ルート"
        above a step "01 出発地点" was two numbering systems on one card, and the
        intro card's list, this sheet and the road instructions each counted a
        different thing. Steps are now the only numbers in the app. */}
    <p className="bh-caption">{complete ? '完成' : 'ルート'}</p>
    <h2>{complete ? '作成したルート' : 'ルートを作る'}</h2>
    {/* The rail stays on screen when the route is finished, with every step
        done: dropping it made 完成 look like a different screen rather than the
        end of the three steps the user was just walked through. */}
    <FlowSteps steps={steps} label="ルート作成の手順" />
    {/* The rider's own last three routes, on this device only. It sits above
        the drawing hints because the weekly commute is the case it exists for:
        restoring is one tap instead of two map taps, and the list is small
        enough (three 44px rows) that the sheet stays scrollable on a phone. */}
    {!complete && recentRoutes.length > 0 && <section className="route-recent" aria-label="最近のルート">
      <div className="route-recent-head">
        <h3>最近のルート</h3>
        <button className="route-recent-clear" onClick={onClearRecent}>全消去</button>
      </div>
      <ul className="route-recent-list">
        {recentRoutes.map((entry) => {
          const label = recentRouteLabel(entry.createdAt)
          return <li key={entry.createdAt}>
            <button className="route-recent-open" onClick={() => onRestoreRecent?.(entry.createdAt)} aria-label={`${label}のルート（${entry.points.length}点）を開く`}>
              <span>{label}</span>
              <span className="route-recent-meta">{entry.points.length}点・{distanceLabel(pathDistanceMeters(entry.points))}</span>
            </button>
            <button className="route-recent-delete" onClick={() => onDeleteRecent?.(entry.createdAt)} aria-label={`${label}のルートを削除`}>削除</button>
          </li>
        })}
      </ul>
    </section>}
    {complete && <p className="route-step">指定した点を道路に沿った線で結んだルートです。通行規制は現地で確認してください。</p>}
    {!complete && chosen === 0 && <p className="route-compact-hint">タップで出発地点と目的地を置きます。地図はドラッグで動かせます。</p>}
    {!complete && chosen > 0 && <StatusHint>{routeStatus === 'loading' ? '道路に沿った線を計算中…' : routeStatus === 'fallback' ? '経路検索に接続できないため、いまは直線で表示しています。' : chosen === 1 ? '目的地をタップしてください。あいだは自動で補います。' : 'タップで経由点を足せます（目的地は固定）。点はドラッグで動かせます。'}</StatusHint>}
    {!complete && routeStatus === 'too-long' && <StatusHint>点と点の間隔は1kmまでです。もっと近くに置いてください。</StatusHint>}
    {!complete && notice && <StatusHint>{notice}</StatusHint>}
    {!complete && atLimit && <StatusHint>これ以上点は置けません。ルートを完成するか、点数を減らしてください。</StatusHint>}
    {/* Standing where the route starts is the most common case, and its first
        tap is the fiddliest one: this places it without hunting on the map. */}
    {!complete && chosen < 2 && <button className="route-secondary" onClick={() => onUseCurrentLocation?.(chosen === 0 ? 'start' : 'end')} disabled={locating} aria-busy={locating}>{locating ? '現在地を取得中…' : chosen === 0 ? '現在地を出発地点にする' : '現在地を目的地にする'}</button>}
    {/* Distance and ride time sit above the report panel: while drawing, how far
        and how long the line is answers "did that land where I meant" faster than
        the report list does, and a phone shows only the top of this sheet. */}
    {count > 0 && <div className="route-stats"><strong>{chosen}点</strong>{count > chosen && <span>自動補完 {count - chosen}点</span>}{count > 1 && <span>線の長さ {distanceLabel(route.distance)}</span>}{count > 1 && <span>推定 {duration}</span>}{!complete && count >= MAX_ROUTE_PLANNER_POINTS - 10 && <span>上限 {MAX_ROUTE_PLANNER_POINTS}点</span>}</div>}
    {!complete && count > 0 && <details className="route-collapsible route-suggest-details">
      <summary>この線の通報 {summary.total > 0 ? `${summary.total}件${summary.blocking > 0 ? `（通りにくい ${summary.blocking}件）` : ''}` : 'なし'}</summary>
      <div className="route-suggest">
      {summary.total === 0
        ? <p className="route-suggest-empty">この線に重なる通報はありません（読み込み済みの範囲で判定）。</p>
        : <>
          <ul className="route-suggest-list">
            {summary.levels.map((level) => <li key={level.value}>
              <span className="legend-color" style={{ background: level.color }} aria-hidden="true" />
              <span className="route-suggest-label">{level.label} {level.count}件</span>
            </li>)}
          </ul>
          {detours.length > 0 && <button className="route-secondary" onClick={onApplyDetours}>よける案を作る（{detours.length}か所）</button>}
          {detours.length === 0 && summary.blocking === 0 && <p className="route-suggest-empty">通りにくい通報はないため、よける案は不要です。</p>}
          {/* Never claim the line is clear: the router can put it back on the same
              street, so the honest statement is that the detour was applied and
              the report still sits under it. */}
          {detours.length === 0 && summary.blocking > 0 && hasDetourPoints && <p className="route-suggest-empty">よける案は反映済みです。それでもこの線は通りにくい通報の上を通るため、点をドラッグして道を変えてください。</p>}
          {detours.length === 0 && summary.blocking > 0 && !hasDetourPoints && <p className="route-suggest-empty">この線を通報の位置でよける案は作れませんでした。点を足すか、ドラッグして道を変えてください。</p>}
        </>}
      <p className="route-suggest-empty">表示中の地図範囲の通報で判定しています。地図を動かすと更新されます。</p>
      </div>
    </details>}
    {count > 0 && <>
      {count > 1 && <details className="route-point-details">
        <summary>{complete ? 'ポイント一覧を確認' : 'ポイント一覧・削除'}</summary>
        <ol className="route-point-list" aria-label="指定したポイント">
          {points.map((point, index) => <li key={index}>
            <span className="route-point-number">{index + 1}</span>
            <span>{index === 0 ? '出発地点' : index === count - 1 ? '目的地' : point.auto ? '自動補完' : '経由点'}</span>
            {!complete && <button onClick={() => onRemove(index)} aria-label={`ポイント${index + 1}を削除`}>削除</button>}
          </li>)}
        </ol>
      </details>}
    </>}
    {!complete && <>
      {/* Rare actions live behind one disclosure so the drawing sheet stays
          short: the summary still names the current preference and the import,
          and the fetch button with its results stays outside and visible. */}
      <details className="route-collapsible">
        <summary>{canPropose ? `設定（${preferenceLabel}・ペース）・GPX取込` : count > 1 ? 'ペース・GPX取込' : 'GPX取込'}</summary>
        {/* Pace sets only the ride-time estimate, so it is a refinement rather
            than a step: on a phone it used to sit directly above the report
            suggestions and push them out of the visible sheet. */}
        {count > 1 && <label className="route-pace">ペース<select value={pace} onChange={(event) => setPace(event.target.value)} aria-label="走行ペース">{PACE_PROFILES.map((option) => <option key={option.value} value={option.value}>{option.label}（{option.kmh}km/h）</option>)}</select></label>}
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
      {alternativesStatus === 'too-long' && <StatusHint>この区間は長すぎて別ルートを取得できません。近い区間で試してください。</StatusHint>}
      {alternativesStatus === 'ready' && alternatives.length > 0 && <div className="route-alternatives">
        <p className="route-compact-hint">出発地点と目的地のあいだで2案を取得しています。大通り率は番号付き道路（国道・県道など）の割合から推定し、不明時は「不明」と表示します。</p>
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
      {/* Step 01 has nothing to undo, clear or finish, so three disabled
          buttons at the bottom of the sheet were dead chrome pointing at a step
          the user had not reached yet. They appear with the first point, which
          is the moment they mean something. */}
      {count > 0 && <div className="route-edit-footer">
        <div className="route-edit-actions">
          <button onClick={onUndo} disabled={count === 0} aria-label="最後の点を戻す"><span className="label-full">最後の点を戻す</span><span className="label-short">戻す</span></button>
          <button onClick={onReset} disabled={count === 0} aria-label="すべて消す"><span className="label-full">すべて消す</span><span className="label-short">消す</span></button>
        </div>
        <button className="route-primary" onClick={onFinish} disabled={count < 2 || !routeReady}>ルートを完成</button>
      </div>}
    </> : <>
      {routeReportCounts.length > 0
        ? <div className="route-stats" aria-label="経路上の報告"><strong>経路上の報告 {routeReports.length}件</strong>{routeReportCounts.map(({ level, count }) => <span key={level.value}><span className="legend-dot" style={{ background: level.color }} aria-hidden="true" />{level.label} {count}</span>)}</div>
        : <div className="route-stats" aria-label="経路上の報告"><strong>経路上の報告 なし</strong></div>}
      <p className="route-compact-hint">経路上の報告は表示中の地図範囲で判定しています。「アプリでナビ」では、報告を避けた経路に計算し直します。</p>
      {/* The two actions a finished route exists for stay pinned to the bottom of
          the sheet on a phone: everything above is a confirmation the rider can
          read at their own pace, but scrolling to reach アプリでナビ would hide the
          one thing this panel is for. */}
      <div className="route-nav-actions">
        <button className="route-primary" onClick={handleOpenApp}>アプリでナビ</button>
        {navNote && <StatusHint>{navNote}</StatusHint>}
        <button className="route-text-button route-download" onClick={onDownload}>GPXを保存</button>
      </div>
      <button className="route-text-button" onClick={onShare}>共有する</button>
      <button className="route-text-button" onClick={onCopyLink}>リンクをコピー</button>
      {notice && <StatusHint>{notice}</StatusHint>}
      <button className="route-text-button" onClick={onResume}>編集を続ける</button>
      {/* The × is the way back to the map, and it drops the line because the
          route lives only in this sheet. Stating the consequence is better than
          letting the user discover it by taking the exit. */}
      <p className="route-compact-hint">×で閉じるとルートは消えます。残す場合はGPXを保存してください。</p>
    </>}
  </section>
}
