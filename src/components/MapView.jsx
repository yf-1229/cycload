import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { MapContainer, TileLayer, Polyline, Rectangle, CircleMarker, Marker, Popup, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { getRoadPoints } from '../lib/roadGeometry.js'
import { classifyPress, clickSuppressed, SUPPRESS_CLICK_MS } from '../lib/press.js'
import { difficultyInfo } from '../lib/difficulty.js'
import { formatAgeLabel } from '../lib/freshness.js'
import { coverageOpacity, reportCoverageCells } from '../lib/reportCoverage.js'
import { routeDirectionMarks } from '../lib/routeDirection.js'
import { INFORMATION_CATEGORIES, ROAD_CATEGORIES } from '../lib/categories.js'
import CycleReferenceLayer from './CycleReferenceLayer.jsx'
import markerIconUrl from 'leaflet/dist/images/marker-icon.png'
import markerShadowUrl from 'leaflet/dist/images/marker-shadow.png'
delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({ iconUrl: markerIconUrl, shadowUrl: markerShadowUrl })

const TILE_URL = import.meta.env.VITE_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const DEFAULT_VIEW={center:[35.6812,139.7671],zoom:13}
function loadMapView(){try{const {lat,lng,zoom}=JSON.parse(localStorage.getItem('cycload_map_view'));if([lat,lng,zoom].every(Number.isFinite)&&Math.abs(lat)<=90&&Math.abs(lng)<=180&&zoom>=2&&zoom<=21)return{center:[lat,lng],zoom}}catch{/* Use the default view. */}return DEFAULT_VIEW}
function ClickHandler({active,onClick}){
  const map = useMapEvents({click: handleClick});
  // Coarse pointers place with a tap while this handler is active (it only is
  // inside a placement task): a press that travels past the slop is the map
  // panning, which stays available, and a held press still places. The native
  // click that follows a touch is ignored for coarse pointers, so one gesture
  // places once. Fine pointers keep the plain click path, which is why desktop
  // behavior is unchanged.
  const coarse = useMemo(() => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches, [])
  // The listeners below are attached for the life of a placement task, not per
  // render: `onClick` is a new function on every App render (a report fetch
  // resolving is enough), and tearing the pointerup listener down mid-press
  // used to drop the point the finger was already lifting for.
  const onClickRef = useRef(onClick)
  onClickRef.current = onClick
  // Every finger currently down on the map. A second one means a pinch, and its
  // release must not drop a waypoint between the two.
  const pointers = useRef(new Set())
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
      // Tapping a Leaflet control (zoom +/−) or an open popup is that control's
      // gesture, not a placement: the point would land underneath the button.
      if (event.target.closest?.('.leaflet-control, .leaflet-popup')) return
      pointers.current.add(event.pointerId)
      down.current = pointers.current.size === 1
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, at: Date.now() }
        : null
    }
    // A placement re-renders the sheet (点を戻す / この区間で決定 appear) or opens
    // the report form, and the browser then dispatches the click of the same
    // touch at the same point — on whatever now sits under the finger. One
    // gesture would place a point and press a control it never saw. The click
    // is swallowed at capture when it carries the placement's coordinates.
    function suppressReleaseClick(x, y) {
      function remove() {
        document.removeEventListener('click', onReleaseClick, true)
        clearTimeout(timer)
      }
      function onReleaseClick(event) {
        if (!clickSuppressed({ placedAt: placedAt.current, now: Date.now() })) return remove()
        if (Math.hypot(event.clientX - x, event.clientY - y) > 2) return
        event.stopPropagation()
        event.preventDefault()
        remove()
      }
      const timer = setTimeout(remove, SUPPRESS_CLICK_MS)
      document.addEventListener('click', onReleaseClick, true)
    }
    // Release is watched on the document because a finger can leave the map
    // before it lifts; otherwise its pointer id would stay in the set and block
    // the next tap.
    function onUp(event) {
      pointers.current.delete(event.pointerId)
      const start = down.current
      down.current = null
      if (!start || start.id !== event.pointerId) return
      const movedPx = Math.hypot(event.clientX - start.x, event.clientY - start.y)
      if (classifyPress({ coarse: true, downAt: start.at, upAt: Date.now(), movedPx, tapPlaces: true }) !== 'place') return
      placedAt.current = Date.now()
      suppressReleaseClick(event.clientX, event.clientY)
      try { navigator.vibrate?.(10) } catch { /* Haptics are best-effort. */ }
      onClickRef.current(map.containerPointToLatLng(map.mouseEventToContainerPoint(event)))
    }
    function onCancel(event) {
      pointers.current.delete(event.pointerId)
      down.current = null
    }
    element.addEventListener('pointerdown', onDown)
    document.addEventListener('pointerup', onUp)
    document.addEventListener('pointercancel', onCancel)
    return () => {
      pointers.current.clear()
      down.current = null
      element.removeEventListener('pointerdown', onDown)
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('pointercancel', onCancel)
    }
  }, [map, active, coarse])
  return null
}
function BoundsHandler({onChange}){const map=useMapEvents({moveend:emit,zoomend:emit});function emit(){const bounds=map.getBounds().pad(.1),center=map.getCenter(),zoom=map.getZoom();try{localStorage.setItem('cycload_map_view',JSON.stringify({lat:center.lat,lng:center.lng,zoom}))}catch{/* Ignore unavailable storage. */}onChange({south:bounds.getSouth(),west:bounds.getWest(),north:bounds.getNorth(),east:bounds.getEast(),zoom,center:{lat:center.lat,lng:center.lng}})}useEffect(emit,[map,onChange]);return null}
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
function ReportLayer({report,onFlag,onHelpful,onConfirm,reportLayers}){const markerRef=useRef(null),lineRef=useRef(null),popupRef=useRef(null),[popupOpen,setPopupOpen]=useState(false); // Leaflet keeps one popup open at a time, so following the map's own open/close events is all it takes to know which report's status regions belong in the document.
 // The nearby list needs to fly to a report and open its popup, but a Leaflet
 // layer is not addressable by report id. Register the layer the popup is
 // actually attached to (polyline for a road, circle for a point) so the list's
 // jump uses the same layer the map user would tap.
 useEffect(()=>{const layer=lineRef.current||markerRef.current;if(!layer)return;reportLayers.current.set(report.id,layer);return()=>{reportLayers.current.delete(report.id)}},[reportLayers,report.id])
 useMapEvents({popupopen:e=>{if(e.popup===popupRef.current)setPopupOpen(true)},popupclose:e=>{if(e.popup===popupRef.current)setPopupOpen(false)}}); const start=[Number(report.start_lat??report.lat),Number(report.start_lng??report.lng)]; const label=report.report_type==='information'?`地図上の情報: ${report.title||INFORMATION_CATEGORIES[report.category]||'便利情報'}`:`地図上の道路: ${difficultyInfo(report.difficulty).label}`; const popup=<Popup ref={popupRef}><ReportDetails report={report} onFlag={onFlag} onHelpful={onHelpful} onConfirm={onConfirm} popupOpen={popupOpen}/></Popup>; if(report.report_type==='information'){const radius=11+Math.min(6,Math.log2(Number(report.helpful_count||0)+1)*2);return <><CircleMarker center={start} radius={radius+4} pathOptions={{color:'#fff',fillColor:'#fff',fillOpacity:.95,weight:2}} interactive={false}/><CircleMarker ref={markerRef} center={start} radius={radius} pathOptions={{color:'#07543e',fillColor:'#19a47d',fillOpacity:1,weight:4}}>{popup}</CircleMarker><KeyboardReport layerRef={markerRef} label={label}/></>} const points=getRoadPoints(report), color=difficultyInfo(report.difficulty).color, dashArray=Number(report.confirmation_count||0)>=3?null:'10 8'; if(Array.isArray(points)&&points.length>1)return <><Polyline positions={points} color="#fff" weight={13} opacity={.95} interactive={false}/><Polyline ref={lineRef} positions={points} color={color} weight={8} opacity={1} dashArray={dashArray}>{popup}</Polyline><KeyboardReport layerRef={lineRef} label={label}/></>; return <><CircleMarker center={start} radius={13} pathOptions={{color:'#fff',fillColor:'#fff',fillOpacity:.95,weight:2}} interactive={false}/><CircleMarker ref={markerRef} center={start} radius={9} pathOptions={{color,fillColor:color,fillOpacity:.95,weight:3}}>{popup}</CircleMarker><KeyboardReport layerRef={markerRef} label={label}/></>}
// Coverage squares are pure data visualization: never interactive, never a
// popup, and never a request on their own. They are laid under the report
// polylines, above tiles: riders must keep tapping the colors that carry data.
function CoverageLayer({reports}){const cells=useMemo(()=>reportCoverageCells(reports),[reports]); return <>{cells.map(cell=><Rectangle key={`${cell.south}:${cell.west}`} bounds={[[cell.south,cell.west],[cell.north,cell.east]]} pathOptions={{color:'#334155',weight:0,fillColor:'#334155',fillOpacity:coverageOpacity(cell.count)}} interactive={false}/>)}</>}
export default function MapView({mapRef,reports,isAddingMode,onMapClick,onBoundsChange,selectedPoints,selectedRoad,routePoints=[],routeLine=[],routeComplete,onMoveRoutePoint,onFlag,onHelpful,onConfirm,referenceRoutes=[],referenceFetchedAt=null,showReference=false,showCoverage=false,mapApiRef}) {
  const [initialView] = useState(loadMapView)
  const start = selectedPoints?.[0], end = selectedPoints?.at(-1)
  const routePath = useMemo(() => routeLine, [routeLine])
  // Only the points the user placed are numbered; the ones the app filled in to
  // keep the share list inside 1km are drawn as small dots. Numbering all of them
  // made an eleven-point line between two taps read as eleven decisions, and the
  // numbers no longer matched what the user remembered choosing.
  // Direction chevrons along the line. The route is ink and 通れない is #111111,
  // both white-cased, so a confirmed 通行止め report on the same street read as
  // the route; the arrows separate the two and answer "which way did I draw
  // this" without borrowing a report's data colour.
  const routeArrows = useMemo(() => routeDirectionMarks(routePath).map((mark, index) => ({
    key: index,
    position: [mark.lat, mark.lng],
    icon: L.divIcon({
      className: 'route-arrow',
      html: `<span style="transform:rotate(${mark.bearing}deg)" aria-hidden="true"></span>`,
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    }),
  })), [routePath])
  const routeIcons = useMemo(() => {
    let chosen = 0
    return routePoints.map((point, index) => {
      const isAuto = Boolean(point.auto)
      if (!isAuto) chosen += 1
      return L.divIcon({
        className: `route-point-marker${isAuto ? ' auto' : ''}${index === 0 ? ' start' : index === routePoints.length - 1 ? ' end' : ''}`,
        html: isAuto ? '<span aria-hidden="true"></span>' : `<span>${chosen}</span>`,
        iconSize: [44,44],
        iconAnchor: [22,22],
      })
    })
  }, [routePoints])
  // One activation path for the nearby list: the same layer a map tap would
  // open. The popup-internal focus helper is reused so the list's keyboard
  // users land on the popup's first action, not on its ×.
  const reportLayers = useRef(new Map())
  useEffect(() => {
    if (!mapApiRef) return
    mapApiRef.current = {
      focusReport(id) {
        const layer = reportLayers.current.get(id)
        if (!layer) return false
        const bounds = layer.getBounds?.()
        const center = layer.getLatLng?.() || (bounds ? bounds.getCenter() : null)
        const map = mapRef.current
        if (center && map) map.flyTo([center.lat, center.lng], Math.max(map.getZoom() || 0, 16))
        layer.openPopup()
        focusPopupContent(layer.getPopup?.()?.getElement?.())
        return true
      },
    }
    return () => { mapApiRef.current = null }
  }, [mapApiRef, mapRef])

  return <MapContainer ref={mapRef} center={initialView.center} zoom={initialView.zoom} className="map-container" style={{cursor:isAddingMode?'crosshair':'grab'}}>
    {/* OSM raster tiles stop at z19; past it the basemap would go blank exactly
        when the user zooms in to place a waypoint precisely. maxNativeZoom keeps
        requesting z19 tiles while maxZoom lets the map stretch them, so the
        imagery stays visible (soft) and click coordinates keep full precision. */}
    <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url={TILE_URL} maxNativeZoom={19} maxZoom={21}/>
    <ClickHandler active={isAddingMode} onClick={onMapClick}/>
    <BoundsHandler onChange={onBoundsChange}/>
    {/* Paint order is the reading order: context layers first (coverage fill,
        then the reference geojson), the community data next, and the line being
        drawn on top of both. Reports used to be last, so their 13px white casing
        cut the route into dashes wherever they crossed it — the one thing on the
        map that must stay continuous while it is being edited. */}
    {showCoverage&&<CoverageLayer reports={reports}/>}
    {showReference&&<CycleReferenceLayer routes={referenceRoutes} fetchedAt={referenceFetchedAt}/>}
    {reports.map(r=><ReportLayer key={r.id} report={r} onFlag={onFlag} onHelpful={onHelpful} onConfirm={onConfirm} reportLayers={reportLayers}/>)}
    {selectedRoad?.length>1&&<Polyline positions={selectedRoad} color="#525252" weight={7} opacity={.9}/>}
    {/* The drawn line is ink, not a difficulty colour: those belong to the
        reports, and a route has no severity. The white casing keeps it legible
        over both the pale basemap and the darker report lines. */}
    {routePath.length>1&&<>
      <Polyline positions={routePath} color="#fff" weight={12} opacity={.95} interactive={false}/>
      {/* Dashed while the line is still being drawn, solid once it is the route.
          The dash is a creation-time option in react-leaflet and is not reapplied
          when it changes, so the finished state remounts the layer; without the
          key the line stayed dashed after ルートを完成. */}
      <Polyline key={routeComplete ? 'route-complete' : 'route-drawing'} positions={routePath} color="#0a0a0a" weight={7} opacity={.95} dashArray={routeComplete ? undefined : '10 7'} interactive={false}/>
      {routeArrows.map((arrow) => <Marker key={arrow.key} position={arrow.position} icon={arrow.icon} interactive={false} keyboard={false} />)}
    </>}
    {routePoints.map((point,index) => <Marker key={index} position={[point.lat,point.lng]} icon={routeIcons[index]} draggable={!routeComplete} bubblingMouseEvents={false} eventHandlers={{dragend:(event)=>onMoveRoutePoint(index,event.target.getLatLng(),event.target)}} title={`ポイント${index+1}`} />)}
    {start&&<CircleMarker center={[start.lat,start.lng]} radius={7} pathOptions={{color:'#0a0a0a',fillColor:'#fff',fillOpacity:1}}/>}
    {end&&selectedPoints.length>1&&<CircleMarker center={[end.lat,end.lng]} radius={7} pathOptions={{color:'#0a0a0a',fillColor:'#0a0a0a',fillOpacity:1}}/>}
  </MapContainer>
}
