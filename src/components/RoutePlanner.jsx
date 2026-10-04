import { MAX_ROUTE_PLANNER_POINTS } from '../lib/distance.js'
import { distanceLabel } from '../lib/routeLimits.js'

// Each hint is its own polite live region instead of the whole sheet being one:
// the point count, the point list and the buttons change on every tap, so a
// sheet-wide region would re-announce all of them with every status change.
// They stay direct children of the section so the sheet's own spacing rules
// keep applying.
function StatusHint({ children }) {
  return <p className="route-compact-hint" role="status" aria-live="polite">{children}</p>
}

export default function RoutePlanner({ points, route, routeStatus, notice, complete, onUndo, onRemove, onFinish, onResume, onReset, onCancel, onDownload, onShowGoogle }) {
  const count = points.length
  const atLimit = count >= MAX_ROUTE_PLANNER_POINTS
  // `complete` marks the finished-route confirmation, which needs the full map
  // height, against the in-progress planner, which must leave map visible.
  return <section className={`route-planner${complete ? ' complete' : ''}`}>
    <button className="route-planner-close" onClick={onCancel} aria-label="ルート作成を閉じる">×</button>
    <h2>{complete ? '作成したルート' : 'ルートを手動で描く'}</h2>
    {(complete || count === 0) && <p className="route-step">{complete ? '指定した点を道路に沿った線で結んだルートです。通行規制は現地で確認してください。' : '地図をタップして点を順に置くと、点を道路に沿った線で結びます。点と点の間隔は1km以内です。'}</p>}
    {!complete && count > 0 && !atLimit && <StatusHint>点を追加・ドラッグで修正</StatusHint>}
    {!complete && routeStatus === 'loading' && <StatusHint>道路に沿った線を計算中…</StatusHint>}
    {!complete && routeStatus === 'fallback' && <StatusHint>経路検索に接続できないため、いまは直線で表示しています。</StatusHint>}
    {!complete && routeStatus === 'too-long' && <StatusHint>点と点の間隔は1kmまでです。もっと近くに置いてください。</StatusHint>}
    {!complete && notice && <StatusHint>{notice}</StatusHint>}
    {!complete && atLimit && <StatusHint>これ以上点は置けません。ルートを完成するか、点数を減らしてください。</StatusHint>}
    {count > 0 && <>
      <div className="route-stats"><strong>{count}点</strong>{count > 1 && <span>線の長さ {distanceLabel(route.distance)}</span>}{!complete && <span>上限 {MAX_ROUTE_PLANNER_POINTS}点</span>}</div>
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
    {!complete ? <>
      <div className="route-edit-actions">
        <button onClick={onUndo} disabled={count === 0}>最後の点を戻す</button>
        <button onClick={onReset} disabled={count === 0}>すべて消す</button>
      </div>
      <button className="route-primary" onClick={onFinish} disabled={count < 2 || !['ready', 'fallback'].includes(routeStatus)}>ルートを完成</button>
    </> : <>
      <button className="route-primary route-download" onClick={onDownload}>GPXを保存</button>
      <button className="route-text-button" onClick={onShowGoogle}>Googleマップで見る（任意）</button>
      <button className="route-text-button" onClick={onResume}>編集を続ける</button>
    </>}
  </section>
}
