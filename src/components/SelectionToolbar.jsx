// One road-selection tool for both uses: road reports and route drawing share
// this overlay — live status text plus pen / eraser / undo / decide — so the
// interaction never re-learns between the two modes. `docked` moves the bar to
// the bottom edge, where the route sheet leaves room (the report mode owns the
// top edge alone).
export default function SelectionToolbar({ text, paintMode = null, onPaintModeChange, undoDisabled, onUndo, primaryLabel, primaryDisabled, onPrimary, docked = false }) {
  return <div className={`instruction-overlay${docked ? ' bottom-docked' : ''}`}>
    <div role="status" aria-live="polite">{text}</div>
    <div className="instruction-actions">
      <button className={`instruction-btn${paintMode === 'pen' ? ' active' : ''}`} onClick={() => onPaintModeChange(paintMode === 'pen' ? null : 'pen')} aria-pressed={paintMode === 'pen'}>ペン</button>
      <button className={`instruction-btn${paintMode === 'eraser' ? ' active' : ''}`} onClick={() => onPaintModeChange(paintMode === 'eraser' ? null : 'eraser')} aria-pressed={paintMode === 'eraser'}>消しゴム</button>
      <button className="instruction-btn" onClick={onUndo} disabled={undoDisabled}>最後の点を戻す</button>
      <button className="instruction-btn primary" onClick={onPrimary} disabled={primaryDisabled}>{primaryLabel}</button>
    </div>
  </div>
}
