function distanceLabel(meters) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(meters >= 10000 ? 0 : 1)} km` : `${Math.round(meters)} m`
}

export default function RoutePlanner({ points, route, complete, onUndo, onRemove, onFinish, onResume, onReset, onCancel, onDownload, onShowGoogle }) {
  const count = points.length
  return <section className="route-planner" aria-live="polite">
    <button className="route-planner-close" onClick={onCancel} aria-label="ルート作成を閉じる">×</button>
    <h2>{complete ? '作成したルート' : 'ルートを手動で描く'}</h2>
    {(complete || count === 0) && <p className="route-step">{complete ? '指定した点を直線で結んだルートです。道路に自動で沿わせていません。' : '地図をタップして点を順に置きます。曲がり角にも追加し、ドラッグで調整。点は直線で結びます。'}</p>}
    {!complete && count > 0 && <p className="route-compact-hint">点を追加・ドラッグで修正</p>}
    {count > 0 && <>
      <div className="route-stats"><strong>{count}点</strong>{count > 1 && <span>線の長さ {distanceLabel(route.distance)}</span>}</div>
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
      <button className="route-primary" onClick={onFinish} disabled={count < 2}>ルートを完成</button>
    </> : <>
      <p className="route-confidence">実際の道路や通行規制は現地で確認してください。</p>
      <button className="route-primary route-download" onClick={onDownload}>GPXを保存</button>
      <button className="route-text-button" onClick={onShowGoogle}>Googleマップで見る（任意）</button>
      <button className="route-text-button" onClick={onResume}>編集を続ける</button>
    </>}
  </section>
}
