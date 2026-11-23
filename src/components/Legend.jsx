import { DIFFICULTY_LEVELS } from '../lib/difficulty.js'
import { REFERENCE_KIND_STYLES, isOsmSource } from '../lib/cycleReference.js'

// The legend is a map overlay, not a document. The five report colours and
// their one-word labels are always readable in one row; everything that only
// explains them (descriptions, dotted-line note, attribution, disclaimer) sits
// behind 詳しく. Both beta layers live in one 開発中 disclosure inside it, so
// they stop competing with the report colours and shipping or dropping them is
// a delete here plus the matching state in App.jsx.
function referenceStatusText({ referenceStatus, referenceRoutes, referenceDetail, referenceError, referenceTruncated }) {
  if (referenceStatus === 'loading') return '参照データを取得中…'
  if (referenceStatus === 'ready') {
    const extra = referenceRoutes.filter((route) => !isOsmSource(route.source)).length
    const osm = referenceRoutes.length - extra
    return `表示中 ${referenceRoutes.length}件（OSM ${osm}${extra ? `・公開データ ${extra}` : ''}）${referenceDetail === 'full' ? '・歩行者自転車道まで含む' : ''}${referenceTruncated ? '・範囲内が多いため一部のみ表示' : ''}・24時間で期限切れ`
  }
  // 0件は「データが無い」ではなく「この範囲はまだ取得していない」。全国投入後も
  // 未投入の地域は残るので、無言で空白にせず状態を出す。
  if (referenceStatus === 'empty') return 'この範囲のデータは未取得です'
  if (referenceStatus === 'zoomed-out') return 'もっとズームイン(14以上)すると表示します'
  if (referenceStatus === 'too-wide') return '範囲が広すぎます。拡大してください'
  if (referenceStatus === 'error') return `参照の取得に失敗しました${referenceError ? `（${referenceError}）` : ''}。地図を動かすと再試行します`
  return '地図を動かすと取得します'
}

export default function Legend({
  showReference,
  onToggleReference,
  showCoverage,
  onToggleCoverage,
  referenceStatus,
  referenceRoutes,
  referenceDetail,
  referenceError,
  referenceTruncated,
  onRetryReference,
  children,
}) {
  return <section className="legend" aria-label="地図の凡例">
    <ul className="legend-scale" aria-label="通報の5段階">
      {DIFFICULTY_LEVELS.map((level) => <li className="legend-scale-item" key={level.value}>
        <span className="legend-color" style={{ background: level.color }} aria-hidden="true" />
        {level.label}
      </li>)}
    </ul>
    {/* The nearby list's toggle sits in this same row, so the map has one
        overlay vocabulary: a 44px summary that opens a paper panel. */}
    {children}
    <details className="legend-more">
      <summary>詳しく<span className="legend-glyph" aria-hidden="true" /></summary>
      <div className="legend-detail">
        <div className="legend-keys">
          <div className="legend-item"><span className="legend-dot info" aria-hidden="true" />駐輪場などの便利情報</div>
          {DIFFICULTY_LEVELS.map((level) => <div className="legend-item" key={level.value}>
            <span className="legend-color" style={{ background: level.color }} aria-hidden="true" />
            {level.label}：{level.description}
          </div>)}
        </div>
        <p className="legend-note">点線はまだ確認が少ない情報です。</p>
        <p className="legend-note">出典: © OpenStreetMap contributors（ODbL）ほか公開データ。通信していない範囲は判定に含まれません。走行可否は現地で確認してください。</p>
        <details className="legend-dev">
          <summary>開発中<span className="legend-beta">β</span><span className="legend-glyph" aria-hidden="true" /></summary>
          <div className="legend-detail">
            <label className="legend-reference-toggle"><input type="checkbox" checked={showReference} onChange={onToggleReference} />自転車レーン参照</label>
            <p className="legend-note">自転車通行区分をOSMから重ねます（報告の5色とは別体系）。</p>
            {showReference && REFERENCE_KIND_STYLES.map((group) => <div className="legend-item" key={group.label}>
              <span className="legend-color reference" style={{ background: group.color, borderColor: group.color, borderStyle: group.dashed ? 'dashed' : 'solid' }} aria-hidden="true" />
              {group.label}
            </div>)}
            {showReference && <p className="legend-note" role="status">{referenceStatusText({ referenceStatus, referenceRoutes, referenceDetail, referenceError, referenceTruncated })}</p>}
            {showReference && referenceStatus === 'error' && <button className="route-text-button" onClick={onRetryReference}>再試行する</button>}
            <label className="legend-reference-toggle"><input type="checkbox" checked={showCoverage} onChange={onToggleCoverage} />通報カバレッジ</label>
            <p className="legend-note">約1.1km角で塗ります。外部へは通信しません。</p>
            <p className="legend-note">色のない所は未通報または未読込の範囲です。</p>
          </div>
        </details>
      </div>
    </details>
  </section>
}
