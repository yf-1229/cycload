import { useEffect, useMemo, useRef, useState } from 'react'
import { MapContainer, TileLayer, Polyline, CircleMarker, Marker, Popup, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { getRoadPoints } from '../lib/roadGeometry.js'
import { difficultyInfo } from '../lib/difficulty.js'
import { INFORMATION_CATEGORIES, ROAD_CATEGORIES } from '../lib/categories.js'
import markerIconUrl from 'leaflet/dist/images/marker-icon.png'
import markerShadowUrl from 'leaflet/dist/images/marker-shadow.png'
delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({ iconUrl: markerIconUrl, shadowUrl: markerShadowUrl })

const TILE_URL = import.meta.env.VITE_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const DEFAULT_VIEW={center:[35.6812,139.7671],zoom:13}
function loadMapView(){try{const {lat,lng,zoom}=JSON.parse(localStorage.getItem('cycload_map_view'));if([lat,lng,zoom].every(Number.isFinite)&&Math.abs(lat)<=90&&Math.abs(lng)<=180&&zoom>=2&&zoom<=19)return{center:[lat,lng],zoom}}catch{/* Use the default view. */}return DEFAULT_VIEW}
function ClickHandler({active,onClick}){useMapEvents({click:e=>active&&onClick(e.latlng)});return null}
function BoundsHandler({onChange}){const map=useMapEvents({moveend:emit});function emit(){const bounds=map.getBounds().pad(.1),center=map.getCenter();try{localStorage.setItem('cycload_map_view',JSON.stringify({lat:center.lat,lng:center.lng,zoom:map.getZoom()}))}catch{/* Ignore unavailable storage. */}onChange({south:bounds.getSouth(),west:bounds.getWest(),north:bounds.getNorth(),east:bounds.getEast()})}useEffect(emit,[map,onChange]);return null}
// Leaflet only makes Marker keyboard-interactive; CircleMarker and Polyline get no
// tabindex, so the report popups (and every action inside them) are mouse/touch only
// without this. Attach on the layer's `add` event because getElement() is still null
// while React commits children before the map container adds them.
function KeyboardReport({layerRef,label}){useEffect(()=>{const layer=layerRef.current;if(!layer)return;let element=null;const onKeyDown=event=>{if(event.key!=='Enter'&&event.key!==' ')return;event.preventDefault();layer.openPopup?.();const popup=layer.getPopup?.()?.getElement?.();popup?.querySelector('button, a[href], [tabindex]:not([tabindex="-1"])')?.focus()};const attach=()=>{element=layer.getElement?.();if(!element)return false;element.setAttribute('tabindex','0');element.setAttribute('role','button');element.setAttribute('aria-label',label);element.addEventListener('keydown',onKeyDown);return true};if(!attach())layer.on('add',attach);return()=>{layer.off('add',attach);element?.removeEventListener('keydown',onKeyDown)}},[layerRef,label]);return null}
function FlagButton({id,onFlag}){const [open,setOpen]=useState(false),[sent,setSent]=useState(false),[error,setError]=useState(''); async function send(reason){try{await onFlag(id,reason);setSent(true);setOpen(false)}catch(e){setError(e.message)}} return <div className="flag-area" onClick={e=>e.stopPropagation()}>{sent?<span className="flag-sent">通報を受け付けました</span>:<>{!open?<button className="flag-button" onClick={()=>setOpen(true)}>この投稿を通報</button>:<div className="flag-reasons">{['虚偽・古い情報','誤った場所','不適切な内容','個人情報・権利侵害','重複・スパム'].map(r=><button key={r} onClick={()=>send(r)}>{r}</button>)}<button onClick={()=>setOpen(false)}>戻る</button></div>}</>}{error&&<span role="alert">{error}</span>}</div>}
function HelpfulButton({report,onHelpful}){const [sent,setSent]=useState(false),[error,setError]=useState(''); async function send(){try{await onHelpful(report.id);setSent(true)}catch(e){setError(e.message)}} return <div className="helpful-area"><button className={sent?'helpful-button sent':'helpful-button'} onClick={send} disabled={sent}>♡ 役に立った {Number(report.helpful_count||0)}</button>{error&&<span role="alert">{error}</span>}</div>}
function ConfirmButton({report,onConfirm}){const [status,setStatus]=useState('idle'),[error,setError]=useState('');async function confirm(){setStatus('checking');try{await onConfirm(report.id);setStatus('sent')}catch(e){setError(e.message);setStatus('idle')}}const count=Number(report.confirmation_count||0);return <div className="confirmation"><strong>{count>=3?'✓ 確認済み':'△ 未確認'}（{count}/3）</strong>{status==='sent'?<span>確認を反映しました</span>:<button onClick={confirm} disabled={status==='checking'}>{status==='checking'?'確認中…':'今もこの情報どおり'}</button>}{error&&<span role="alert">{error}</span>}</div>}
function ReportDetails({report,onFlag,onHelpful,onConfirm}){const date=report.created_at?new Date(report.created_at).toLocaleDateString('ja-JP'):''; const items=report.source_reports||[report], level=difficultyInfo(report.average_difficulty??report.difficulty), confirmationReport={...items[0],confirmation_count:report.confirmation_count??items[0].confirmation_count}, roadCategories=[...new Set(items.map(item=>ROAD_CATEGORIES[item.category]).filter(Boolean))]; const shown=Number(report.average_difficulty??report.difficulty), recent=Number(report.recent_average), recentLevel=report.is_aggregated&&Number.isFinite(recent)&&Math.abs(recent-shown)>=2?difficultyInfo(recent):null; return <div className="popup-content">{report.report_type==='information'?<><div className="info-category">{INFORMATION_CATEGORIES[report.category]||'便利情報'}</div><strong>{report.title||INFORMATION_CATEGORIES[report.category]||'便利情報'}</strong>{report.description&&<p>{report.description}</p>}<HelpfulButton report={report} onHelpful={onHelpful}/></>:<><div className="popup-difficulty">{level.label}<small>{level.description}</small></div>{recentLevel&&<div className="popup-recent">直近の報告では「{recentLevel.label}」</div>}{roadCategories.length>0&&<div className="road-reasons">{roadCategories.map(category=><span key={category}>{category}</span>)}</div>}{items.length===1&&report.description&&<p className="popup-description">{report.description}</p>}{items.length>1&&<><div className="popup-meta">この区間の投稿 {items.length}件</div><ul className="report-list">{items.map(item=><li key={item.id}><span>{new Date(item.created_at).toLocaleDateString('ja-JP')}・{difficultyInfo(item.difficulty).label}</span>{item.description&&<small>{item.description}</small>}<FlagButton id={item.id} onFlag={onFlag}/></li>)}</ul></>}</>}<ConfirmButton report={confirmationReport} onConfirm={onConfirm}/>{items.length===1&&<FlagButton id={items[0].id} onFlag={onFlag}/>} {date&&<div className="popup-date">投稿日: {date}</div>}</div>}
function ReportLayer({report,onFlag,onHelpful,onConfirm}){const markerRef=useRef(null),lineRef=useRef(null); const start=[Number(report.start_lat??report.lat),Number(report.start_lng??report.lng)]; const label=report.report_type==='information'?`地図上の情報: ${report.title||INFORMATION_CATEGORIES[report.category]||'便利情報'}`:`地図上の道路: ${difficultyInfo(report.difficulty).label}`; const popup=<Popup><ReportDetails report={report} onFlag={onFlag} onHelpful={onHelpful} onConfirm={onConfirm}/></Popup>; if(report.report_type==='information'){const radius=11+Math.min(6,Math.log2(Number(report.helpful_count||0)+1)*2);return <><CircleMarker center={start} radius={radius+4} pathOptions={{color:'#fff',fillColor:'#fff',fillOpacity:.95,weight:2}} interactive={false}/><CircleMarker ref={markerRef} center={start} radius={radius} pathOptions={{color:'#07543e',fillColor:'#19a47d',fillOpacity:1,weight:4}}>{popup}</CircleMarker><KeyboardReport layerRef={markerRef} label={label}/></>} const points=getRoadPoints(report), color=difficultyInfo(report.difficulty).color, dashArray=Number(report.confirmation_count||0)>=3?null:'10 8'; if(Array.isArray(points)&&points.length>1)return <><Polyline positions={points} color="#fff" weight={13} opacity={.95} interactive={false}/><Polyline ref={lineRef} positions={points} color={color} weight={8} opacity={1} dashArray={dashArray}>{popup}</Polyline><KeyboardReport layerRef={lineRef} label={label}/></>; return <><CircleMarker center={start} radius={13} pathOptions={{color:'#fff',fillColor:'#fff',fillOpacity:.95,weight:2}} interactive={false}/><CircleMarker ref={markerRef} center={start} radius={9} pathOptions={{color,fillColor:color,fillOpacity:.95,weight:3}}>{popup}</CircleMarker><KeyboardReport layerRef={markerRef} label={label}/></>}
export default function MapView({mapRef,reports,isAddingMode,onMapClick,onBoundsChange,selectedPoints,selectedRoad,routePoints=[],routeComplete,onMoveRoutePoint,onFlag,onHelpful,onConfirm}) {
  const [initialView] = useState(loadMapView)
  const start = selectedPoints?.[0], end = selectedPoints?.at(-1)
  const routePath = useMemo(() => routePoints.map(({lat,lng}) => [lat,lng]), [routePoints])
  const routeIcons = useMemo(() => routePoints.map((_,index) => L.divIcon({
    className: `route-point-marker ${index === 0 ? 'start' : index === routePoints.length-1 ? 'end' : ''}`,
    html: `<span>${index+1}</span>`,
    iconSize: [44,44],
    iconAnchor: [22,22],
  })), [routePoints])

  return <MapContainer ref={mapRef} center={initialView.center} zoom={initialView.zoom} className="map-container" style={{cursor:isAddingMode?'crosshair':'grab'}}>
    <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url={TILE_URL}/>
    <ClickHandler active={isAddingMode} onClick={onMapClick}/>
    <BoundsHandler onChange={onBoundsChange}/>
    {routePath.length>1&&<>
      <Polyline positions={routePath} color="#fff" weight={12} opacity={.95} interactive={false}/>
      <Polyline positions={routePath} color="#2563eb" weight={7} opacity={.95} dashArray={routeComplete ? undefined : '10 7'} interactive={false}/>
    </>}
    {routePoints.map((point,index) => <Marker key={index} position={[point.lat,point.lng]} icon={routeIcons[index]} draggable={!routeComplete} bubblingMouseEvents={false} eventHandlers={{dragend:(event)=>onMoveRoutePoint(index,event.target.getLatLng())}} title={`ポイント${index+1}`} />)}
    {start&&<CircleMarker center={[start.lat,start.lng]} radius={7} pathOptions={{color:'#096b52',fillColor:'#fff',fillOpacity:1}}/>}
    {end&&selectedPoints.length>1&&<CircleMarker center={[end.lat,end.lng]} radius={7} pathOptions={{color:'#096b52',fillColor:'#096b52',fillOpacity:1}}/>}
    {selectedRoad?.length>1&&<Polyline positions={selectedRoad} color="#087f5b" weight={7} opacity={.9}/>}
    {reports.map(r=><ReportLayer key={r.id} report={r} onFlag={onFlag} onHelpful={onHelpful} onConfirm={onConfirm}/>)}
  </MapContainer>
}
