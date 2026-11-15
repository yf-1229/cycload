import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { MapContainer, TileLayer, Polyline, Rectangle, CircleMarker, Marker, Popup, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { getRoadPoints } from '../lib/roadGeometry.js'
import { classifyPress, clickSuppressed } from '../lib/press.js'
import { collectStrokePoint } from '../lib/paintStroke.js'
import { difficultyInfo } from '../lib/difficulty.js'
import { formatAgeLabel } from '../lib/freshness.js'
import { coverageOpacity, reportCoverageCells } from '../lib/reportCoverage.js'
import { INFORMATION_CATEGORIES, ROAD_CATEGORIES } from '../lib/categories.js'
import CycleReferenceLayer from './CycleReferenceLayer.jsx'
import markerIconUrl from 'leaflet/dist/images/marker-icon.png'
import markerShadowUrl from 'leaflet/dist/images/marker-shadow.png'
delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({ iconUrl: markerIconUrl, shadowUrl: markerShadowUrl })

const TILE_URL = import.meta.env.VITE_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const DEFAULT_VIEW={center:[35.6812,139.7671],zoom:13}
function loadMapView(){try{const {lat,lng,zoom}=JSON.parse(localStorage.getItem('cycload_map_view'));if([lat,lng,zoom].every(Number.isFinite)&&Math.abs(lat)<=90&&Math.abs(lng)<=180&&zoom>=2&&zoom<=19)return{center:[lat,lng],zoom}}catch{/* Use the default view. */}return DEFAULT_VIEW}
function ClickHandler({active,onClick}){
  const map = useMapEvents({click: handleClick});
  // Coarse pointers place with a held press; the release still fires Leaflet's
  // click, so placements suppress the click that follows them. Fine pointers
  // keep the plain click path, which is why desktop behavior is unchanged.
  const coarse = useMemo(() => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches, [])
  const down = useRef(null)
  const placedAt = useRef(NaN)
  function handleClick(event) {
    if (!active) return
    if (clickSuppressed({ placedAt: placedAt.current, now: Date.now() })) return
    if (coarse) return
    onClick(event.latlng)
  }
  useEffect(() => {
    if (!active || !coarse) return
    const element = map.getContainer()
    function onDown(event) {
      down.current = { x: event.clientX, y: event.clientY, at: Date.now() }
    }
    function onUp(event) {
      const start = down.current
      down.current = null
      if (!start) return
      const movedPx = Math.hypot(event.clientX - start.x, event.clientY - start.y)
      if (classifyPress({ coarse: true, downAt: start.at, upAt: Date.now(), movedPx }) !== 'place') return
      placedAt.current = Date.now()
      try { navigator.vibrate?.(10) } catch { /* Haptics are best-effort. */ }
      onClick(map.containerPointToLatLng(map.mouseEventToContainerPoint(event)))
    }
    function onCancel() { down.current = null }
    element.addEventListener('pointerdown', onDown)
    element.addEventListener('pointerup', onUp)
    element.addEventListener('pointercancel', onCancel)
    return () => {
      element.removeEventListener('pointerdown', onDown)
      element.removeEventListener('pointerup', onUp)
      element.removeEventListener('pointercancel', onCancel)
    }
  }, [map, active, coarse, onClick])
  return null
}
// Paint stroke collection: tracks a single pointer's press→move→up path with
// 5m minimum spacing (collectStrokePoint) and previews the stroke as an
// imperative Leaflet polyline. The preview never goes through React state:
// lifting every move to App re-rendered every report on the map at rAF rate,
// which is what made drawing stutter. Callbacks are read through refs, so the
// listeners bind once per activation instead of re-binding each render (the
// handlers used to be fresh functions every render). A second pointer cancels
// the stroke; rAF coalesces move bursts. On finalize the 20px eraser radius is
// converted to meters from the current zoom.
function PaintHandler({ active, onStroke, onErase, color = '#087f5b' }) {
  const map = useMapEvents({})
  const strokeRef = useRef([])
  const drawingRef = useRef(false)
  const rafRef = useRef(0)
  const pendingRef = useRef(null)
  const previewRef = useRef(null)
  const strokeCbRef = useRef(onStroke)
  const eraseCbRef = useRef(onErase)
  const colorRef = useRef(color)
  useEffect(() => {
    strokeCbRef.current = onStroke
    eraseCbRef.current = onErase
    colorRef.current = color
  })
  function previewPoints() {
    return strokeRef.current.map((p) => [p.lat, p.lng])
  }
  function ensurePreview() {
    if (!previewRef.current) {
      previewRef.current = L.polyline([], { color: colorRef.current, weight: 3, opacity: .6, interactive: false }).addTo(map)
    }
    previewRef.current.setLatLngs(previewPoints())
  }
  function clearPreview() {
    previewRef.current?.remove()
    previewRef.current = null
  }
  useEffect(() => {
    if (!active) {
      drawingRef.current = false
      strokeRef.current = []
      clearPreview()
      return
    }
    const element = map.getContainer()
    element.style.touchAction = 'none'
    function toLatLng(event) {
      return map.containerPointToLatLng(map.mouseEventToContainerPoint(event))
    }
    function onDown(event) {
      if (!event.isPrimary || event.buttons !== 1) {
        // Second pointer or non-primary: discard the in-progress stroke.
        if (drawingRef.current) {
          drawingRef.current = false
          strokeRef.current = []
          clearPreview()
        }
        return
      }
      drawingRef.current = true
      strokeRef.current = [toLatLng(event)]
      ensurePreview()
    }
    function onMove(event) {
      if (!drawingRef.current || !event.isPrimary) return
      pendingRef.current = event
      if (rafRef.current) return
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0
        const e = pendingRef.current
        pendingRef.current = null
        if (!e || !drawingRef.current) return
        const next = toLatLng(e)
        const last = strokeRef.current.at(-1)
        if (collectStrokePoint(last, next)) {
          strokeRef.current.push(next)
          ensurePreview()
        }
      })
    }
    function onUp(event) {
      if (!drawingRef.current || !event.isPrimary) return
      drawingRef.current = false
      const done = strokeRef.current
      strokeRef.current = []
      // Drop the preview before App decides: a rejected stroke is re-shown from
      // App's rawStroke, an accepted one disappears into the snapped route.
      clearPreview()
      if (done.length < 2) return
      // Convert 20px to meters at the current zoom: meters per pixel at equator.
      const center = map.getCenter()
      const mpp = 156543.03392 * Math.cos(center.lat * Math.PI / 180) / Math.pow(2, map.getZoom())
      const radiusMeters = 20 * mpp
      if (eraseCbRef.current) eraseCbRef.current({ trail: done, radiusMeters })
      strokeCbRef.current?.(done, true)
    }
    function onCancel() {
      if (!drawingRef.current) return
      drawingRef.current = false
      strokeRef.current = []
      clearPreview()
    }
    element.addEventListener('pointerdown', onDown)
    element.addEventListener('pointermove', onMove)
    element.addEventListener('pointerup', onUp)
    element.addEventListener('pointercancel', onCancel)
    return () => {
      element.style.touchAction = ''
      element.removeEventListener('pointerdown', onDown)
      element.removeEventListener('pointermove', onMove)
      element.removeEventListener('pointerup', onUp)
      element.removeEventListener('pointercancel', onCancel)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      drawingRef.current = false
      strokeRef.current = []
      clearPreview()
    }
  }, [map, active])
  return null
}
function BoundsHandler({onChange}){const map=useMapEvents({moveend:emit,zoomend:emit});function emit(){const bounds=map.getBounds().pad(.1),center=map.getCenter(),zoom=map.getZoom();try{localStorage.setItem('cycload_map_view',JSON.stringify({lat:center.lat,lng:center.lng,zoom}))}catch{/* Ignore unavailable storage. */}onChange({south:bounds.getSouth(),west:bounds.getWest(),north:bounds.getNorth(),east:bounds.getEast(),zoom})}useEffect(emit,[map,onChange]);return null}
// Leaflet only makes Marker keyboard-interactive; CircleMarker and Polyline get no
// tabindex, so the report popups (and every action inside them) are mouse/touch only
// without this. Attach on the layer's `add` event because getElement() is still null
// while React commits children before the map container adds them.
// Leaflet renders a popup's close button after the popup content, so focusing the
// first focusable node of the popup element lands on ×: Tab then leaves the popup
// and the popup's own actions are only reachable backwards, with Shift+Tab. The
// first action inside the content is what a keyboard user expects to land on.
const POPUP_FOCUSABLE = 'button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'
function focusFirstPopupControl(popup) {
  const content = popup?.querySelector('.leaflet-popup-content')
  // A popup that closed before this runs has no client rects left, so it cannot steal focus.
  const target = [...(content?.querySelectorAll(POPUP_FOCUSABLE) || [])].find((node) => node.getClientRects().length)
  target?.focus()
  return !!target
}
// The popup's children are portalled into Leaflet's content node only once that
// node exists, which happens on the popup's first open, and React commits the
// portal shortly after the popupopen event. The content is therefore looked for
// again for a short while rather than once — on a timer, because a background
// tab gets almost no animation frames and the retry would stall there.
function focusPopupContent(popup, attempts = 10) {
  if (!popup || focusFirstPopupControl(popup)) return
  if (attempts > 0) setTimeout(() => focusPopupContent(popup, attempts - 1), 20)
}
function KeyboardReport({layerRef,label}){useEffect(()=>{const layer=layerRef.current;if(!layer)return;let element=null,openElement=null;// Leaflet's own Escape handling hangs off its Keyboard handler, whose hooks this build never attaches, so a popup opened from the keyboard is dismissed here instead. The listener lives on the document for as long as that popup is open, so Escape still closes it once focus has moved on to the map.
const onPopupKeyDown=event=>{if(event.key!=='Escape')return;event.preventDefault();layer.closePopup?.()};const onKeyDown=event=>{if(event.key!=='Enter'&&event.key!==' ')return;event.preventDefault();layer.openPopup?.();openElement=layer.getPopup?.()?.getElement?.();document.addEventListener('keydown',onPopupKeyDown);focusPopupContent(openElement)};
// Leaflet tears the popup out of the DOM on close, so focus is left on <body> and
// the place the popup was opened from is lost. This fires before the removal, so a
// focus still inside the popup counts too, and a user who has moved on is left alone.
const onPopupClose=()=>{document.removeEventListener('keydown',onPopupKeyDown);const focus=document.activeElement;const strayed=focus===document.body||(openElement&&openElement.contains(focus));openElement=null;if(strayed)element?.focus()};const attach=()=>{element=layer.getElement?.();if(!element)return false;element.setAttribute('tabindex','0');element.setAttribute('role','button');element.setAttribute('aria-label',label);element.addEventListener('keydown',onKeyDown);layer.on('popupclose',onPopupClose);return true};if(!attach())layer.on('add',attach);return()=>{layer.off('add',attach);layer.off('popupclose',onPopupClose);document.removeEventListener('keydown',onPopupKeyDown);element?.removeEventListener('keydown',onKeyDown)}},[layerRef,label]);return null}
// A live region only announces what changes inside it after the region itself is
// in the DOM, so the popup's status regions are mounted when the popup opens and
// only their contents change afterwards. They are dropped again on close: every
// report renders its popup tree whether it is open or not, so a viewport of
// reports would otherwise hold hundreds of live regions.
function FlagButton({id,onFlag,popupOpen}){const [open,setOpen]=useState(false),[sent,setSent]=useState(false),[error,setError]=useState(''); const reasonsId=useId(),triggerRef=useRef(null),reasonsRef=useRef(null),sentRef=useRef(null),firstRun=useRef(true); async function send(reason){try{await onFlag(id,reason);setSent(true);setOpen(false)}catch(e){setError(e.message)}} // The reason row replaces the trigger instead of sitting under it, so this is a replacement and not a disclosure: aria-expanded would advertise a state that no element can report, and the focused trigger is destroyed by the swap. aria-controls still names the group it fills, and that group stays in the DOM while collapsed so it always resolves. Focus therefore moves to whatever takes the trigger's place: the first reason on open, the trigger again on 戻る, the sent message once a reason is used. The first run is skipped so that opening a popup still leaves focus where the keyboard handler put it, and the sent message carries the status role so that filling it in is the change the region announces.
 useEffect(()=>{if(firstRun.current){firstRun.current=false;return}if(open)reasonsRef.current?.querySelector('button')?.focus();else if(sent)sentRef.current?.focus();else triggerRef.current?.focus()},[open,sent])
 return <div className="flag-area" onClick={e=>e.stopPropagation()}>{popupOpen&&<span className="flag-sent" role="status" aria-live="polite" tabIndex={-1} ref={sentRef}>{sent?'通報を受け付けました':''}</span>}{sent||<>{!open&&<button className="flag-button" ref={triggerRef} aria-controls={reasonsId} onClick={()=>setOpen(true)}>この投稿を通報</button>}<div className="flag-reasons" id={reasonsId} ref={reasonsRef}>{open&&['虚偽・古い情報','誤った場所','不適切な内容','個人情報・権利侵害','重複・スパム'].map(r=><button key={r} onClick={()=>send(r)}>{r}</button>)}{open&&<button onClick={()=>setOpen(false)}>戻る</button>}</div></>}{error&&<span role="alert">{error}</span>}</div>}
function HelpfulButton({report,onHelpful,popupOpen}){const [sent,setSent]=useState(false),[error,setError]=useState(''); async function send(){try{await onHelpful(report.id);setSent(true)}catch(e){setError(e.message)}} // The vote shows up as a count inside this button, so the whole area is the region: the number and the disabled state are the only things that change once a vote lands.
 return <div className="helpful-area" role={popupOpen?'status':undefined} aria-live={popupOpen?'polite':undefined}><button className={sent?'helpful-button sent':'helpful-button'} onClick={send} disabled={sent}>♡ 役に立った {Number(report.helpful_count||0)}</button>{error&&<span role="alert">{error}</span>}</div>}
function ConfirmButton({report,onConfirm,popupOpen}){const [status,setStatus]=useState('idle'),[error,setError]=useState('');async function confirm(){setStatus('checking');try{await onConfirm(report.id);setStatus('sent')}catch(e){setError(e.message);setStatus('idle')}}const count=Number(report.confirmation_count||0); // Checking, success and the new count are all heard inside this row, so the row is the region that announces them; the error keeps its own alert. The button is never swapped for a span on success: removing the focused node closes the Leaflet popup, while HelpfulButton's keep-and-disable pattern keeps it open.
 return <div className="confirmation" role={popupOpen?'status':undefined} aria-live={popupOpen?'polite':undefined}><strong>{count>=3?'✓ 確認済み':'△ 未確認'}（{count}/3）</strong><button onClick={confirm} disabled={status!=='idle'}>{status==='checking'?'確認中…':status==='sent'?'確認を反映しました':'今もこの情報どおり'}</button>{error&&<span role="alert">{error}</span>}</div>}
function ReportDetails({report,onFlag,onHelpful,onConfirm,popupOpen}){const date=report.created_at?new Date(report.created_at).toLocaleDateString('ja-JP'):''; const items=report.source_reports||[report], level=difficultyInfo(report.average_difficulty??report.difficulty), confirmationReport={...items[0],confirmation_count:report.confirmation_count??items[0].confirmation_count}, roadCategories=[...new Set(items.map(item=>ROAD_CATEGORIES[item.category]).filter(Boolean))]; const shown=Number(report.average_difficulty??report.difficulty), recent=Number(report.recent_average), recentLevel=report.is_aggregated&&Number.isFinite(recent)&&Math.abs(recent-shown)>=2?difficultyInfo(recent):null; const lastConfirmedAge=formatAgeLabel(report.last_confirmed_at??items[0].last_confirmed_at); return <div className="popup-content">{report.report_type==='information'?<><div className="info-category">{INFORMATION_CATEGORIES[report.category]||'便利情報'}</div><strong>{report.title||INFORMATION_CATEGORIES[report.category]||'便利情報'}</strong>{report.description&&<p>{report.description}</p>}<HelpfulButton report={report} onHelpful={onHelpful} popupOpen={popupOpen}/></>:<><div className="popup-difficulty">{level.label}<small>{level.description}</small></div>{recentLevel&&<div className="popup-recent">直近の報告では「{recentLevel.label}」</div>}{roadCategories.length>0&&<div className="road-reasons">{roadCategories.map(category=><span key={category}>{category}</span>)}</div>}{items.length===1&&report.description&&<p className="popup-description">{report.description}</p>}{items.length>1&&<><div className="popup-meta">この区間の投稿 {items.length}件</div><ul className="report-list">{items.map(item=><li key={item.id}><span>{new Date(item.created_at).toLocaleDateString('ja-JP')}・{difficultyInfo(item.difficulty).label}</span>{item.description&&<small>{item.description}</small>}<FlagButton id={item.id} onFlag={onFlag} popupOpen={popupOpen}/></li>)}</ul></>}</>}<ConfirmButton report={confirmationReport} onConfirm={onConfirm} popupOpen={popupOpen}/>{items.length===1&&<FlagButton id={items[0].id} onFlag={onFlag} popupOpen={popupOpen}/>} {date&&<div className="popup-date">投稿日: {date}</div>}{lastConfirmedAge&&<div className="popup-date">最終確認: {lastConfirmedAge}</div>}</div>}
function ReportLayer({report,onFlag,onHelpful,onConfirm}){const markerRef=useRef(null),lineRef=useRef(null),popupRef=useRef(null),[popupOpen,setPopupOpen]=useState(false); // Leaflet keeps one popup open at a time, so following the map's own open/close events is all it takes to know which report's status regions belong in the document.
 useMapEvents({popupopen:e=>{if(e.popup===popupRef.current)setPopupOpen(true)},popupclose:e=>{if(e.popup===popupRef.current)setPopupOpen(false)}}); const start=[Number(report.start_lat??report.lat),Number(report.start_lng??report.lng)]; const label=report.report_type==='information'?`地図上の情報: ${report.title||INFORMATION_CATEGORIES[report.category]||'便利情報'}`:`地図上の道路: ${difficultyInfo(report.difficulty).label}`; const popup=<Popup ref={popupRef}><ReportDetails report={report} onFlag={onFlag} onHelpful={onHelpful} onConfirm={onConfirm} popupOpen={popupOpen}/></Popup>; if(report.report_type==='information'){const radius=11+Math.min(6,Math.log2(Number(report.helpful_count||0)+1)*2);return <><CircleMarker center={start} radius={radius+4} pathOptions={{color:'#fff',fillColor:'#fff',fillOpacity:.95,weight:2}} interactive={false}/><CircleMarker ref={markerRef} center={start} radius={radius} pathOptions={{color:'#07543e',fillColor:'#19a47d',fillOpacity:1,weight:4}}>{popup}</CircleMarker><KeyboardReport layerRef={markerRef} label={label}/></>} const points=getRoadPoints(report), color=difficultyInfo(report.difficulty).color, dashArray=Number(report.confirmation_count||0)>=3?null:'10 8'; if(Array.isArray(points)&&points.length>1)return <><Polyline positions={points} color="#fff" weight={13} opacity={.95} interactive={false}/><Polyline ref={lineRef} positions={points} color={color} weight={8} opacity={1} dashArray={dashArray}>{popup}</Polyline><KeyboardReport layerRef={lineRef} label={label}/></>; return <><CircleMarker center={start} radius={13} pathOptions={{color:'#fff',fillColor:'#fff',fillOpacity:.95,weight:2}} interactive={false}/><CircleMarker ref={markerRef} center={start} radius={9} pathOptions={{color,fillColor:color,fillOpacity:.95,weight:3}}>{popup}</CircleMarker><KeyboardReport layerRef={markerRef} label={label}/></>}
// Coverage squares are pure data visualization: never interactive, never a
// popup, and never a request on their own. They are laid under the report
// polylines, above tiles: riders must keep tapping the colors that carry data.
function CoverageLayer({reports}){const cells=useMemo(()=>reportCoverageCells(reports),[reports]); return <>{cells.map(cell=><Rectangle key={`${cell.south}:${cell.west}`} bounds={[[cell.south,cell.west],[cell.north,cell.east]]} pathOptions={{color:'#334155',weight:0,fillColor:'#334155',fillOpacity:coverageOpacity(cell.count)}} interactive={false}/>)}</>}
export default function MapView({mapRef,reports,isAddingMode,onMapClick,onBoundsChange,selectedPoints,selectedRoad,routePoints=[],routeLine=[],routeComplete,onMoveRoutePoint,onFlag,onHelpful,onConfirm,referenceRoutes=[],referenceFetchedAt=null,showReference=false,showCoverage=false,paintMode=null,rawStroke=[],onPaintStroke,onPaintErase,paintColor='#087f5b'}) {
  const [initialView] = useState(loadMapView)
  const start = selectedPoints?.[0], end = selectedPoints?.at(-1)
  const routePath = useMemo(() => routeLine, [routeLine])
  const routeIcons = useMemo(() => routePoints.map((_,index) => L.divIcon({
    className: `route-point-marker ${index === 0 ? 'start' : index === routePoints.length-1 ? 'end' : ''}`,
    html: `<span>${index+1}</span>`,
    iconSize: [44,44],
    iconAnchor: [22,22],
  })), [routePoints])
  const paintActive = paintMode != null
  const rawStrokeColor = paintColor || '#087f5b'

  return <MapContainer ref={mapRef} center={initialView.center} zoom={initialView.zoom} className="map-container" style={{cursor:isAddingMode?'crosshair':'grab',touchAction:paintActive?'none':undefined}} dragging={!paintActive}>
    <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url={TILE_URL}/>
    <ClickHandler active={isAddingMode && !paintActive} onClick={onMapClick}/>
    <PaintHandler active={paintActive && paintMode === 'pen'} onStroke={onPaintStroke} onErase={null} color={rawStrokeColor}/>
    <PaintHandler active={paintActive && paintMode === 'eraser'} onStroke={onPaintStroke} onErase={onPaintErase} color={rawStrokeColor}/>
    <BoundsHandler onChange={onBoundsChange}/>
    {rawStroke.length>1&&<Polyline positions={rawStroke.map(p=>[p.lat,p.lng])} color={rawStrokeColor} weight={3} opacity={.6} interactive={false}/>}
    {routePath.length>1&&<>
      <Polyline positions={routePath} color="#fff" weight={12} opacity={.95} interactive={false}/>
      <Polyline positions={routePath} color="#007AFF" weight={7} opacity={.95} dashArray={routeComplete ? undefined : '10 7'} interactive={false}/>
    </>}
    {routePoints.map((point,index) => <Marker key={index} position={[point.lat,point.lng]} icon={routeIcons[index]} draggable={!routeComplete} bubblingMouseEvents={false} eventHandlers={{dragend:(event)=>onMoveRoutePoint(index,event.target.getLatLng(),event.target)}} title={`ポイント${index+1}`} />)}
    {start&&<CircleMarker center={[start.lat,start.lng]} radius={7} pathOptions={{color:'#096b52',fillColor:'#fff',fillOpacity:1}}/>}
    {end&&selectedPoints.length>1&&<CircleMarker center={[end.lat,end.lng]} radius={7} pathOptions={{color:'#096b52',fillColor:'#096b52',fillOpacity:1}}/>}
    {selectedRoad?.length>1&&<Polyline positions={selectedRoad} color="#087f5b" weight={7} opacity={.9}/>}
    {showCoverage&&<CoverageLayer reports={reports}/>}
    {showReference&&<CycleReferenceLayer routes={referenceRoutes} fetchedAt={referenceFetchedAt}/>}
    {reports.map(r=><ReportLayer key={r.id} report={r} onFlag={onFlag} onHelpful={onHelpful} onConfirm={onConfirm}/>)}
  </MapContainer>
}
