import { DIFFICULTY_LEVELS } from '../lib/difficulty.js'

const STATUS_HEADINGS = {
  'select-start': 'ルートを作る',
  'select-end': '目的地を選ぶ',
  loading: 'ルートを検索中',
  ready: 'おすすめルート',
  blocked: '候補を選べません',
  error: 'ルートを作れませんでした',
}

function distanceLabel(meters) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(meters >= 10000 ? 0 : 1)} km` : `${Math.round(meters)} m`
}

function durationLabel(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60))
  return minutes >= 60 ? `約${Math.floor(minutes / 60)}時間${minutes % 60 ? `${minutes % 60}分` : ''}` : `約${minutes}分`
}

function RouteSummary({ route }) {
  return <>
    <div className="route-distance">{distanceLabel(route.distance)} <span>{durationLabel(route.duration)}</span></div>
    <p className="route-note">OSMの候補 {route.candidateCount} 本を比較しました。{route.matchedReports > 0 ? `Cycload投稿 ${route.matchedReports} 件を反映しています。` : 'この範囲の道路投稿はまだありません。'}</p>
    {route.matchedReports > 0 && <dl className="route-breakdown">
      {DIFFICULTY_LEVELS.map((level) => <div key={level.value}><dt><span style={{ background: level.color }} />{level.label}</dt><dd>{distanceLabel(route.affectedMeters[level.value] || 0)}</dd></div>)}
    </dl>}
    <p className="route-confidence">{route.matchedReports > 0 && '確認済みの投稿は100%、未確認の投稿は50%の重みで採点します。通行不可は候補から除外します。'}道路の安全・通行可否は現地で確認してください。</p>
  </>
}

export default function RoutePlanner({ status, points, route, error, profile, onProfileChange, onReset, onCancel, onDownload, onShowGoogle }) {
  const hasStart = points.length > 0
  return <section className="route-planner" aria-live="polite" aria-atomic="true">
    <button className="route-planner-close" onClick={onCancel} aria-label="ルート作成を閉じる">×</button>
    <h2>{STATUS_HEADINGS[status] || 'ルートを作る'}</h2>
    <fieldset className="route-profile"><legend>ルートの優先条件</legend>
      <label><input type="radio" name="route-profile" value="shopping" checked={profile === 'shopping'} onChange={() => onProfileChange('shopping')} /> 荷物・子乗せ（段差・砂利・急坂を避ける）</label>
      <label><input type="radio" name="route-profile" value="standard" checked={profile === 'standard'} onChange={() => onProfileChange('standard')} /> 通常の自転車ルート</label>
    </fieldset>
    {status === 'select-start' && <p className="route-step">地図をタップして出発地点を選んでください。</p>}
    {status === 'select-end' && <><p className="route-step">地図をタップして目的地を選んでください。</p>{hasStart && <button className="route-text-button" onClick={onReset}>出発地を選び直す</button>}</>}
    {status === 'loading' && <p>OSMの候補とCycloadの道路情報を照合しています。</p>}
    {status === 'ready' && route && <><RouteSummary route={route}/><button className="route-primary route-download" onClick={onDownload}>GPXを保存</button><button className="route-text-button" onClick={onShowGoogle}>Googleマップで見る（任意）</button><button className="route-text-button" onClick={onReset}>出発地を選び直す</button></>}
    {status === 'blocked' && <><p>OSMの候補すべてに、Cycloadで「通れない」と報告された区間があります。</p><button className="route-primary" onClick={onReset}>別の地点を選ぶ</button></>}
    {status === 'error' && <><p className="route-error" role="alert">{error}</p><button className="route-primary" onClick={onReset}>もう一度選ぶ</button></>}
    <p className="route-provider">ルート: <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noreferrer">OpenStreetMap routing</a> · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noreferrer">地図を修正</a></p>
  </section>
}
