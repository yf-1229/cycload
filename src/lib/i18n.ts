// The app's one dictionary. Every user-visible string is `key -> { ja, en }`;
// there is no i18n library and no message catalogue per component. Pure, so
// node:test can exercise it without a browser.
//
// Login of the strings that carry values: `{name}` is replaced at call time.
// Unknown keys fall back to the key itself so a missing translation is loud in
// development instead of rendering an empty label.

import type { Language } from './types.ts'

export const LANGUAGES: Language[] = ['ja', 'en']
export const DEFAULT_LANGUAGE: Language = 'ja'
const STORAGE_KEY = 'cycload_lang'

const MESSAGES: Record<string, { ja: string; en: string }> = {
  'meta.title': { ja: 'Cycload｜自転車で、通れる道が見える。', en: 'Cycload — See the roads you can actually ride.' },
  'meta.description': {
    ja: '段差、急坂、工事、通行止め。サイクリストの声でつくる、サイクリストのための通りやすさマップ。',
    en: 'Bumps, steep hills, roadworks, closures. A rideability map made by cyclists, for cyclists.',
  },

  'common.unknown': { ja: '不明', en: 'Unknown' },
  'common.none': { ja: 'なし', en: 'None' },
  'common.delete': { ja: '削除', en: 'Delete' },
  'common.back': { ja: '戻る', en: 'Back' },
  'common.close': { ja: '閉じる', en: 'Close' },
  'common.retry': { ja: '再試行する', en: 'Try again' },
  'common.required': { ja: '必須', en: 'Required' },

  'lang.group': { ja: '言語', en: 'Language' },
  'lang.ja': { ja: '日本語', en: 'Japanese' },
  'lang.en': { ja: 'English', en: 'English' },
  'lang.switchJa': { ja: '日本語に切り替える', en: 'Switch to Japanese' },
  'lang.switchEn': { ja: '英語に切り替える', en: 'Switch to English' },

  'app.skip': { ja: '地図へスキップ', en: 'Skip to map' },
  'app.demo': { ja: 'デモモード：データと通報キューはこのブラウザにのみ保存されます', en: 'Demo mode: data and the report queue are stored only in this browser.' },
  'app.themeDark': { ja: 'ダークモードにする', en: 'Switch to dark mode' },
  'app.themeLight': { ja: 'ライトモードにする', en: 'Switch to light mode' },
  'app.menu': { ja: 'メニュー', en: 'Menu' },
  'app.siteMenu': { ja: 'サイトメニュー', en: 'Site menu' },
  'app.howto': { ja: '使い方', en: 'How to use' },
  'app.usage': { ja: '使い方の詳細', en: 'Detailed how-to' },
  'app.terms': { ja: '利用規約', en: 'Terms' },
  'app.privacy': { ja: 'プライバシー', en: 'Privacy' },
  'app.rideReport': { ja: '走行後レポート', en: 'After-ride report' },
  // The app is the front door, so product feedback lives here rather than
  // behind the per-report 通報 flow, which only moderates one post.
  'app.feedback': { ja: 'ご意見・不具合報告', en: 'Feedback and issues' },
  // The prototype's brand pill has room for the long label on a desktop and not
  // on a phone, the same trade the mobile action bar makes.
  'app.feedbackShort': { ja: 'ご意見', en: 'Feedback' },

  // Home-page ad slots (docs/adsense.md). The label directly above a live slot
  // is exactly 「広告» and nothing else may be added next to it (stealth-
  // marketing rule); the fallback card is labelled PR so it can never be
  // mistaken for an ad.
  'ads.region': { ja: '広告', en: 'Advertisement' },
  'ads.label': { ja: '広告', en: 'Advertisement' },
  'ads.pr': { ja: 'PR', en: 'PR' },
  'ads.prTitle': { ja: 'branchead の姉妹サービス', en: 'More from branchead' },
  'ads.prJouhou': { ja: 'jouhou — 情報Ⅰを図解とデモで学ぶ', en: 'jouhou — learn Informatics I with diagrams and demos' },
  'ads.prOyster': { ja: 'Oyster — チーム運営アプリ', en: 'Oyster — team operations app' },
  'ads.prBranchead': { ja: 'branchead.com — スタジオのサイト', en: 'branchead.com — the studio site' },

  'intro.label': { ja: 'Cycloadの使い方', en: 'How Cycload works' },
  'intro.caption': { ja: 'はじめに', en: 'Start here' },
  // The card teaches the loop the product exists for — read, contribute,
  // confirm — rather than route drawing, which is the category's script and not
  // the reason a coverage map is worth opening. The two sentences that make the
  // data honest (a colourless area, an expiring confirmation) are here, not
  // three disclosures into the legend.
  'intro.title': { ja: '通りにくい道を、みんなで持ち寄る地図。', en: 'A map of hard-to-ride roads, kept by riders.' },
  // Three sentences, and each step holds one line at 360px: the card has to fit
  // above the 2x2 action bar on a 360x640 phone, and a longer body pushed its
  // closing line behind the bar.
  'intro.body': {
    ja: '地図の色は走りにくさ（快適〜通れない）です。色のない所は未通報か未読込。投稿も確認も、登録なしで日本国内から。',
    en: 'Colours are ridability, from comfortable to impassable. No colour means unreported or not loaded. Posting and confirming take no account, from within Japan.',
  },
  'intro.step1.title': { ja: '色を読む', en: 'Read the colours' },
  'intro.step1.body': { ja: '走りにくさと理由で選ぶ', en: 'Choose by colour and reason' },
  'intro.step2.title': { ja: '投稿する', en: 'Post what you rode' },
  'intro.step2.body': { ja: '段差・砂利・工事を線で共有', en: 'Share bumps, gravel, works' },
  'intro.step3.title': { ja: '確認する', en: 'Confirm it still holds' },
  'intro.step3.body': { ja: '3人の確認で確定、30日で失効', en: 'Three confirmations settle it; they expire in 30 days' },
  // The reaction gesture is the new first move: it is the cheapest contribution
  // (no form, no captcha on the first posts) and it teaches the drag vocabulary
  // the report flow reuses. The three steps above stay as the secondary rails.
  'intro.stepReaction.title': { ja: '道に👍/✗を付ける', en: 'React to a road' },
  'intro.stepReaction.body': { ja: '気に入った道を長押し→ドラッグして👍、通れない道は✗', en: 'Press and hold a road you like, drag, then 👍; a blocked one gets ✗' },
  // The card's action row is the first move, not a second explanation: each
  // entry is one existing UI operation the visitor can start right there (#57).
  'intro.nextSteps': { ja: '最初の一手', en: 'First steps' },
  'intro.seeReports': { ja: '近くの報告を見る', en: 'See nearby reports' },
  'intro.startPost': { ja: '走りにくい道を投稿する', en: 'Post a hard-to-ride road' },
  'intro.seeUsage': { ja: '使い方を見る', en: 'How to use' },
  // The body now carries the Japan-only rule and the no-account promise, so the
  // closing line keeps only what it does not: who the map is for and what can be
  // posted. Repeating the same facts cost two lines on a 360px phone.
  'intro.note': {
    ja: '対象はサイクリストです。道路と駐輪場は地図から投稿できます。',
    en: 'Cycload is for cyclists; post roads and bike parking from the map.',
  },

  'error.appCaption': { ja: 'エラー', en: 'Error' },
  'error.appTitle': { ja: '表示に失敗しました', en: 'The page could not be shown' },
  'error.appBody': { ja: 'ルートはこの端末に保存されています。再読み込みすると続けられます。', en: 'Your routes are stored on this device. Reload to carry on.' },
  'error.panelCaption': { ja: 'エラー', en: 'Error' },
  'error.panelTitle': { ja: 'この画面を表示できませんでした', en: 'This panel could not be shown' },
  'error.panelBody': { ja: 'ルートの内容は残っています。再表示するか、ページを再読み込みしてください。', en: 'Your route is still here. Try showing it again, or reload the page.' },
  'error.retry': { ja: '再表示', en: 'Show again' },
  'error.reload': { ja: '再読み込み', en: 'Reload' },

  // Place search: the entry a rider needs before there is anything to pan to.
  'search.caption': { ja: '検索', en: 'Search' },
  'search.title': { ja: '場所を探す', en: 'Find a place' },
  'search.open': { ja: '場所を探す', en: 'Find a place' },
  'search.label': { ja: '住所・駅名・地名', en: 'Address, station or place' },
  'search.placeholder': { ja: '例: 渋谷駅', en: 'e.g. Shibuya Station' },
  'search.submit': { ja: '探す', en: 'Search' },
  'search.loading': { ja: '検索しています…', en: 'Searching…' },
  'search.empty': { ja: '見つかりませんでした。別の言い方で試してください。', en: 'Nothing found. Try another wording.' },
  'search.error': { ja: '検索できませんでした。通信環境を確認してください。', en: 'Could not search. Check your connection.' },
  'search.unavailable': { ja: '場所の検索はいま利用できません。地図を動かして探してください。', en: 'Place search is unavailable right now. Move the map instead.' },
  'search.rateLimited': { ja: '検索の回数が上限に達しました。少し待ってからお試しください。', en: 'Too many searches. Wait a moment and try again.' },
  'search.demo': { ja: 'デモモードでは場所を検索できません。地図を動かしてください。', en: 'Place search needs the API; in demo mode, move the map instead.' },
  'search.results': { ja: '検索結果', en: 'Results' },
  'search.note': { ja: '地図をその場所へ移動します。まわりの報告は移動後に読み込みます。', en: 'Moves the map there; reports around it load after the move.' },
  'search.here': { ja: 'ここへ移動', en: 'Go here' },
  'search.routeFromHere': { ja: 'ここを出発地にしてルート作成', en: 'Plan a route from here' },
  'search.routeFromHereShort': { ja: '出発地', en: 'From' },
  'search.routeToHere': { ja: 'ここを目的地にしてルート作成', en: 'Plan a route to here' },
  'search.routeToHereShort': { ja: '目的地', en: 'To' },

  'notice.loadError': { ja: '情報を取得できませんでした。地図を動かすと再読み込みします。', en: 'Could not load reports. Move the map to try again.' },
  'notice.loading': { ja: '情報を読み込んでいます…', en: 'Loading reports…' },
  'notice.loadMore': { ja: 'この範囲をさらに読み込む', en: 'Load more in this area' },
  'notice.loadingShort': { ja: '読み込み中…', en: 'Loading…' },
  'notice.empty': {
    ja: 'この範囲に報告はまだありません。地図を動かすか、最初の1件を投稿してください',
    en: 'No reports here yet. Move the map, or post the first one.',
  },
  'notice.emptyDismiss': {
    ja: 'この案内を閉じる',
    en: 'Dismiss this note',
  },
  'thanks.title': { ja: '投稿しました', en: 'Posted' },
  'thanks.body': { ja: '情報の共有ありがとうございます。', en: 'Thanks for sharing.' },

  'mapActions.label': { ja: '地図の操作', en: 'Map actions' },
  'mapActions.location': { ja: '現在地', en: 'My location' },
  'mapActions.locating': { ja: '現在地を取得中…', en: 'Finding your location…' },
  'mapActions.place': { ja: '場所を投稿', en: 'Post a place' },
  'mapActions.placeShort': { ja: '場所投稿', en: 'Post place' },
  'mapActions.road': { ja: '道路を投稿', en: 'Post a road' },
  'mapActions.roadShort': { ja: '道路投稿', en: 'Post road' },
  'mapActions.route': { ja: 'ルートを作る', en: 'Draw a route' },
  'mapActions.routeShort': { ja: 'ルート作成', en: 'New route' },

  'road.start': { ja: '区間のはじまりをタップ（道路に自動で合わせます）', en: 'Tap where the stretch starts (it snaps to the road)' },
  'road.startCoarse': { ja: '区間のはじまりをタップ（道路に自動で合わせます。地図はドラッグで動かせます）', en: 'Tap where the stretch starts (it snaps to the road; drag the map to move it)' },
  'road.tooLong': { ja: '点と点の間隔は1km、合計は10kmまでです。もっと近い点をタップしてください', en: 'Points must be within 1 km of each other and 10 km in total. Tap a closer point.' },
  'road.loading': { ja: '道路に沿ったルートを計算中…', en: 'Calculating the route along the road…' },
  'road.end': { ja: '区間のおわりをタップ', en: 'Tap where the stretch ends' },
  'road.fallback': { ja: '経路検索に接続できないため直線で結んでいます。必要なら経由点を追加してください', en: 'The router is unreachable, so these points are joined by straight lines. Add a via point if needed.' },
  'road.confirm': { ja: '線を確認して「この区間で決定」を押してください', en: 'Check the line, then press “Confirm this stretch”' },
  'info.snapping': { ja: 'タップした地点を最寄りの道路に合わせています…', en: 'Snapping the tapped spot to the nearest road…' },
  'info.chosen': { ja: 'この場所で投稿するか、地図をタップして選び直してください', en: 'Post this place, or tap the map to choose again.' },
  'info.tap': { ja: '追加したい場所をタップしてください', en: 'Tap the place you want to add' },
  'info.tapCoarse': { ja: '追加したい場所をタップしてください（地図はドラッグで動かせます）', en: 'Tap the place you want to add (drag the map to move it)' },

  'route.spacing': { ja: '点と点の間隔は1kmまでです。もっと近くに置いてください。', en: 'Points must be within 1 km of each other. Place it closer.' },
  'route.tooLong': { ja: 'この区間は遠すぎます（{required}点必要、上限{max}点）。途中をタップして区切ってください。', en: 'This stretch is too far ({required} points needed, {max} max). Tap a point in between to split it.' },
  'route.duplicateTap': { ja: 'そこにはすでに点があります。別の場所を選んでください。', en: 'There is already a point there. Pick another spot.' },
  'route.deleteTooMany': { ja: 'この点を消すと必要な点が{required}点になり、上限{max}点を超えます。代わりに近くの点をドラッグしてまとめてください。', en: 'Deleting this point needs {required} points, over the {max}-point limit. Drag a nearby point to merge them instead.' },
  'route.removeFailed': { ja: 'この点は消せませんでした。', en: 'Could not delete this point.' },
  'route.moveTooMany': { ja: 'この位置だと必要な点が{required}点になり、上限{max}点を超えます。もっと近くにドラッグしてください。', en: 'At this position the route needs {required} points, over the {max}-point limit. Drag it closer.' },
  'route.moveFailed': { ja: '点をその位置へ動かせませんでした。', en: 'Could not move the point there.' },
  'route.reverse': { ja: 'スタートとゴールを逆にする', en: 'Reverse start and destination' },
  'route.reversed': { ja: 'ルートの向きを逆にしました。出発と目的地が入れ替わります。', en: 'Route reversed. Start and destination are swapped.' },
  'route.unreversed': { ja: 'ルートの向きをもとに戻しました。', en: 'Route direction restored.' },
  'route.handleAdded': { ja: 'ここを通るように点を追加しました。位置はドラッグで直せます。', en: 'Point added to bend the line here. Drag it to adjust.' },
  'route.handle': { ja: 'ここをドラッグして線を動かす', en: 'Drag here to move the line' },
  'route.sampleTooLong': { ja: 'この案は長すぎて、50点のルートに変換できません。区間を短くしてください。', en: 'This option is too long to turn into a 50-point route. Shorten the stretch.' },
  'route.detourNone': { ja: 'この線をよける必要のある報告はありません。', en: 'No reports on this line need avoiding.' },
  'route.detourTooLong': { ja: 'よける案は{required}点になり、上限{max}点を超えます。区間を短くしてください。', en: 'The detour would need {required} points, over the {max}-point limit. Shorten the stretch.' },
  'route.detourApplied': { ja: '報告{count}件をよける案に更新しました。点はドラッグで調整できます。', en: 'Route updated to avoid reports: {count}. Drag the points to adjust it.' },
  'route.geoUnavailable': { ja: 'この環境では現在地を取得できません。', en: 'Current location is unavailable in this environment.' },
  'route.geoDenied': { ja: '現在地を取得できません。位置情報の許可を確認してください。', en: 'Could not get your location. Check the location permission.' },
  'route.saveFailed': { ja: 'この端末にルートを保存できませんでした。ルートはそのまま使えます。', en: 'Could not save this route on this device; the route still works.' },
  'route.restoreFailed': { ja: '保存したルートを開けませんでした。作り直してください。', en: 'Could not open the saved route. Draw it again.' },
  'route.deleteFailed': { ja: '最近のルートの削除を保存できませんでした。', en: 'Could not save the recent-route deletion.' },
  'route.clearFailed': { ja: '最近のルートを消去できませんでした。', en: 'Could not clear the recent routes.' },
  'route.gpxFailed': { ja: 'GPXファイルを生成できませんでした。', en: 'Could not generate the GPX file.' },
  'route.linkCopied': { ja: '共有リンクをコピーしました', en: 'Share link copied' },
  'route.linkCopyFailed': { ja: 'リンクをコピーできませんでした', en: 'Could not copy the link' },
  'route.shared': { ja: '共有しました', en: 'Shared' },
  'route.sharedViaClipboard': { ja: '共有先がないためリンクをコピーしました', en: 'No share target, so the link was copied' },
  'route.shareTitle': { ja: 'Cycloadルート', en: 'Cycload route' },
  'route.shareText': { ja: '自転車ルート（{distance}）', en: 'Bicycle route ({distance})' },

  'route.caption': { ja: 'ルート', en: 'Route' },
  'route.captionComplete': { ja: '完成', en: 'Done' },
  'route.title': { ja: 'ルートを作る', en: 'Draw a route' },
  'route.titleComplete': { ja: '作成したルート', en: 'Your route' },
  'route.steps': { ja: 'ルート作成の手順', en: 'Route steps' },
  'route.recent': { ja: '最近のルート', en: 'Recent routes' },
  'route.recentClear': { ja: '全消去', en: 'Clear all' },
  'route.recentOpen': { ja: '{label}のルート（{count}点）を開く', en: 'Open the route from {label} ({count} pts)' },
  'route.recentDelete': { ja: '{label}のルートを削除', en: 'Delete the route from {label}' },
  'route.recentMeta': { ja: '{count}点・{distance}', en: '{count} pts · {distance}' },
  'route.savedRoute': { ja: '保存したルート', en: 'Saved route' },
  'route.completeNote': { ja: '指定した点を道路に沿った線で結んだルートです。通行規制は現地で確認してください。', en: 'A route joining your points along roads. Check closures on site.' },
  'route.hintStart': { ja: 'タップまたは地名入力で出発地点と目的地を置きます。地図はドラッグで動かせます。', en: 'Tap the map or type a place name to set the start and destination. Drag the map to move it.' },
  'route.statusLoading': { ja: '道路に沿った線を計算中…', en: 'Calculating the line along roads…' },
  'route.statusFallback': { ja: '経路検索に接続できないため、いまは直線で表示しています。', en: 'The router is unreachable, so straight lines are shown for now.' },
  'route.statusDestination': { ja: '目的地をタップしてください。あいだは自動で補います。', en: 'Tap the destination. The gap fills itself.' },
  'route.statusVia': { ja: 'タップで経由点を足せます（目的地は固定）。点はドラッグで動かせます。', en: 'Tap to add a via point (the destination stays fixed). Drag points to move them.' },
  'route.atLimit': { ja: 'これ以上点は置けません。ルートを完成するか、点数を減らしてください。', en: 'No more points can be placed. Finish the route or remove some.' },
  'route.useLocationStart': { ja: '現在地を出発地点にする', en: 'Start from my location' },
  'route.useLocationEnd': { ja: '現在地を目的地にする', en: 'End at my location' },
  'route.placeStart': { ja: '出発地点の地名', en: 'Start place name' },
  'route.placeEnd': { ja: '目的地の地名', en: 'Destination place name' },
  'route.placeSelect': { ja: 'ここに設定', en: 'Set here' },
  'route.placeEndDisabled': { ja: '先に出発地点を決めてください', en: 'Set the start place first' },
  'route.placeStartSet': { ja: '出発地点を{name}にしました', en: 'Start set to {name}' },
  'route.placeEndSet': { ja: '目的地を{name}にしました', en: 'Destination set to {name}' },
  'route.pendingDestinationSet': { ja: '目的地を{name}にしました。出発地を選んでください', en: 'Destination set to {name}. Now choose a start' },
  'route.statsPoints': { ja: '{count}点', en: 'Points: {count}' },
  'route.statsAuto': { ja: '自動補完 {count}点', en: 'Auto points: {count}' },
  'route.statsDistance': { ja: '線の長さ {distance}', en: 'Length {distance}' },
  'route.statsEstimate': { ja: '推定 {duration}', en: 'Est. {duration}' },
  // While the router works, App's distance is the straight line between the
  // points; naming the pending state stops it printing a number that changes.
  'route.statsDistancePending': { ja: '線の長さ 計算中…', en: 'Length: calculating…' },
  'route.statsEstimatePending': { ja: '推定 計算中…', en: 'Est.: calculating…' },
  'route.statsLimit': { ja: '上限 {max}点', en: 'Limit {max} points' },
  'route.reportsSummary': { ja: 'この線の報告 {summary}', en: 'Reports on this line: {summary}' },
  'route.reportsCount': { ja: '{count}件', en: '{count}' },
  'route.reportsBlocking': { ja: '（通りにくい {count}件）', en: ' ({count} hard to pass)' },
  'route.reportsNone': { ja: 'なし', en: 'none' },
  'route.noOverlap': { ja: 'この線に重なる報告はありません（読み込み済みの範囲で判定）。', en: 'No reports overlap this line (judged from the loaded area).' },
  'route.detourMake': { ja: 'よける案を作る（{count}か所）', en: 'Make a detour (places: {count})' },
  'route.detourNotNeeded': { ja: '通りにくい報告はないため、よける案は不要です。', en: 'No hard-to-pass reports, so no detour is needed.' },
  'route.detourAppliedNote': { ja: 'よける案は反映済みです。それでもこの線は通りにくい報告の上を通るため、点をドラッグして道を変えてください。', en: 'The detour is applied, but the line still crosses hard-to-pass reports. Drag the points to change the road.' },
  'route.detourImpossible': { ja: 'この線を報告の位置でよける案は作れませんでした。点を足すか、ドラッグして道を変えてください。', en: 'Could not build a detour around the reports. Add a point or drag the line to change the road.' },
  'route.judgedVisible': { ja: '表示中の地図範囲の報告で判定しています。地図を動かすと更新されます。', en: 'Judged from reports in the visible map area; it updates as you move the map.' },
  'route.pointsConfirm': { ja: 'ポイント一覧を確認', en: 'View points' },
  'route.pointsEdit': { ja: 'ポイント一覧・削除', en: 'Points and delete' },
  'route.pointsList': { ja: '指定したポイント', en: 'Your points' },
  'route.pointStart': { ja: '出発地点', en: 'Start' },
  'route.pointEnd': { ja: '目的地', en: 'Destination' },
  'route.pointAuto': { ja: '自動補完', en: 'Auto' },
  'route.pointVia': { ja: '経由点', en: 'Via' },
  'route.removePoint': { ja: 'ポイント{number}を削除', en: 'Delete point {number}' },
  'route.settingsSummary': { ja: '設定（{preference}・ペース）・GPX取込', en: 'Settings ({preference}, pace) · Import GPX' },
  'route.paceImportSummary': { ja: 'ペース・GPX取込', en: 'Pace · Import GPX' },
  'route.importSummary': { ja: 'GPX取込', en: 'Import GPX' },
  // With two or more points chosen the same disclosure also holds the place-name
  // fields (#64), so its summary names them first.
  'route.placesSettingsSummary': { ja: '地名で出発地・目的地を変更・設定（{preference}・ペース）・GPX取込', en: 'Change start/destination by name · Settings ({preference}, pace) · Import GPX' },
  'route.placesPaceImportSummary': { ja: '地名で出発地・目的地を変更・ペース・GPX取込', en: 'Change start/destination by name · Pace · Import GPX' },
  'route.pace': { ja: 'ペース', en: 'Pace' },
  'route.paceLabel': { ja: '走行ペース', en: 'Riding pace' },
  'route.paceOption': { ja: '{label}（{kmh}km/h）', en: '{label} ({kmh} km/h)' },
  'route.preference': { ja: 'ルートの好み', en: 'Route preference' },
  'route.importing': { ja: 'GPXを読み込み中…', en: 'Importing GPX…' },
  'route.import': { ja: 'GPXを読み込む', en: 'Import GPX' },
  'route.importFailed': { ja: 'GPXファイルを読み込めませんでした', en: 'Could not read the GPX file' },
  'route.alternativesLoading': { ja: '別ルートを検索中…', en: 'Searching for other routes…' },
  'route.alternativesAgain': { ja: '別ルートを再検索', en: 'Search again' },
  'route.alternatives': { ja: '別ルートも見る（2案）', en: 'See other routes (2 options)' },
  'route.alternativesError': { ja: '別ルートを取得できませんでした。少し待って再試行してください。', en: 'Could not get other routes. Wait a moment and try again.' },
  'route.alternativesTooLong': { ja: 'この区間は長すぎて別ルートを取得できません。近い区間で試してください。', en: 'This stretch is too long for alternatives. Try a shorter one.' },
  'route.alternativesNote': { ja: '出発地点と目的地のあいだで2案を取得しています。大通り率は番号付き道路（国道・県道など）の割合から推定し、不明時は「不明」と表示します。', en: 'Two options between your start and destination. The arterial share is estimated from numbered roads (national and prefectural); when unknown it shows “Unknown”.' },
  'route.alternativesList': { ja: 'ルート候補', en: 'Route options' },
  'route.recommended': { ja: 'おすすめ', en: 'Recommended' },
  'route.candidate': { ja: '候補{number}', en: 'Option {number}' },
  'route.distanceLabel': { ja: '距離 {distance}', en: 'Distance {distance}' },
  'route.arterial': { ja: '大通り率 {ratio}', en: 'Arterial {ratio}' },
  'route.closedOverlap': { ja: '「通れない」報告と重なるため、選好に関わらず後順位にしています。', en: 'Overlaps an “Impassable” report, so it ranks lower regardless of preference.' },
  'route.showThis': { ja: 'この線で表示', en: 'Show this line' },
  'route.editUndo': { ja: '最後の点を戻す', en: 'Undo last point' },
  'route.editUndoShort': { ja: '戻す', en: 'Undo' },
  'route.editClear': { ja: 'すべて消す', en: 'Clear all' },
  'route.editClearShort': { ja: '消す', en: 'Clear' },
  'route.finish': { ja: 'ルートを完成', en: 'Finish route' },
  'route.reportsOnRoute': { ja: '経路上の報告', en: 'Reports on the route' },
  'route.reportsOnRouteCount': { ja: '経路上の報告 {count}件', en: 'Reports on the route: {count}' },
  'route.reportsOnRouteNone': { ja: '経路上の報告 なし', en: 'No reports on the route' },
  // A route that leaves the loaded viewport was judged only where it was
  // visible: the stat must name its own scope rather than claim なし.
  'route.reportsOnRouteNoneScoped': { ja: '表示範囲内の報告 なし（範囲外は未判定）', en: 'No reports within the visible area (outside it is unjudged)' },
  'route.reportsOnRouteNote': { ja: '経路上の報告は表示中の地図範囲で判定しています。「アプリでナビ」では、報告を避けた経路に計算し直します。', en: 'Reports on the route are judged from the visible map area. “Navigate in the app” recalculates around them.' },
  'route.openApp': { ja: 'アプリでナビ', en: 'Navigate in the app' },
  'route.appMissing': { ja: 'アプリを開けませんでした。共有リンクでもルートを渡せます。', en: 'Could not open the app. You can still pass the route with a share link.' },
  'route.appMissingInstall': { ja: 'アプリが開かない場合は、Androidアプリをインストールしてください。', en: 'If the app does not open, install the Android app.' },
  // Until the Play listing exists (#43) the sheet must not send riders looking
  // for an app that cannot be installed: the same slot says it is in
  // preparation, and `route.playStore` takes over once VITE_PLAY_STORE_URL is set.
  'route.appPending': { ja: 'Androidアプリは準備中です（Play ストアで公開予定）。共有リンクでもルートを渡せます。', en: 'The Android app is in preparation (coming to the Play Store). You can still pass the route with a share link.' },
  'route.playStore': { ja: 'Play ストアで入手', en: 'Get it on Google Play' },
  'route.download': { ja: 'GPXを保存', en: 'Save GPX' },
  'route.share': { ja: '共有する', en: 'Share' },
  'route.copyLink': { ja: 'リンクをコピー', en: 'Copy link' },
  'route.resume': { ja: '編集を続ける', en: 'Keep editing' },
  'route.closeWarning': { ja: '×で地図に戻ります。ルートは「最近のルート」に残っています。', en: 'The × returns you to the map. Your route stays in Recent routes.' },
  // With no Play listing the handoff cannot succeed, so the button says so and
  // the working alternatives are stated before the tap, not after it.
  'route.openAppPending': { ja: 'アプリでナビ（準備中）', en: 'Navigate in the app (coming soon)' },
  'route.appPendingNote': { ja: 'Androidアプリは公開準備中です。今はGPXか共有リンクでルートを渡せます。', en: 'The Android app is still in preparation. For now, pass the route as GPX or a share link.' },
  'route.close': { ja: 'ルートを閉じて地図に戻る', en: 'Close the route and return to the map' },

  // Sunset overlay on the route sheet (#61). Sunset/twilight come from the
  // on-device NOAA calculation in src/lib/sunTimes.ts; the arrival estimate is
  // the same distance/pace figure the sheet already shows, so it is an
  // estimate, not a navigation ETA. The warnings advise preparation without
  // promising safety — the app never claims a night ride is fine.
  'route.sunInfo': { ja: '日没 {sunset}（市民薄明終了 {civilDusk}）・到着見込み {arrival}', en: 'Sunset {sunset} (civil dusk {civilDusk}) · est. arrival {arrival}' },
  'route.sunWarnSunset': { ja: '到着見込みは日没後です。ライトの準備をおすすめします。', en: 'Estimated arrival is after sunset. Bringing a light is advisable.' },
  'route.sunWarnCivil': { ja: '到着見込みは市民薄明の終了後です。ライトと反射材の準備をおすすめします。', en: 'Estimated arrival is after civil dusk. A light and reflectors are advisable.' },

  'pref.recommended': { ja: 'おすすめ', en: 'Recommended' },
  'pref.recommended.desc': { ja: '報告回避と距離のバランス', en: 'Balance of avoiding reports and distance' },
  'pref.arterial': { ja: '大通り優先', en: 'Main roads' },
  'pref.arterial.desc': { ja: '分かりやすい道を優先', en: 'Prefer easy-to-follow roads' },
  'pref.quiet': { ja: '裏道・静か優先', en: 'Quiet streets' },
  'pref.quiet.desc': { ja: '大通りを避ける', en: 'Avoid main roads' },
  'route.reason.closed': { ja: '「通れない」報告{count}件と重なります', en: 'Impassable reports on the line: {count}' },
  'route.reason.avoid': { ja: '走りにくさ報告{count}件と重なります', en: 'Reported as hard to pass: {count}' },
  'route.reason.clear': { ja: '走りにくさ報告との重なりなし', en: 'No difficulty reports on the line' },
  'route.reason.arterial': { ja: '大通り率{ratio}', en: 'Arterial {ratio}' },
  'route.reason.distance': { ja: '距離{distance}', en: 'Distance {distance}' },
  'route.reason.reference': { ja: '自転車レーン等と約{distance}重なる', en: 'Overlaps cycle infrastructure for about {distance}' },
  'route.reason.recommendedPrefix': { ja: 'おすすめ: ', en: 'Recommended: ' },

  'difficulty.0.label': { ja: '快適', en: 'Comfortable' },
  'difficulty.0.description': { ja: '問題なく走れる', en: 'Ride without trouble' },
  'difficulty.1.label': { ja: '注意', en: 'Caution' },
  'difficulty.1.description': { ja: '少し気をつける', en: 'Take a little care' },
  'difficulty.2.label': { ja: '避けたい', en: 'Avoid' },
  'difficulty.2.description': { ja: '不慣れなら別ルート', en: 'Another route if you are new' },
  'difficulty.3.label': { ja: '押し歩き', en: 'Walk it' },
  'difficulty.3.description': { ja: '乗って通るのは危険', en: 'Riding through is dangerous' },
  'difficulty.4.label': { ja: '通れない', en: 'Impassable' },
  'difficulty.4.description': { ja: '通行止め・自転車禁止', en: 'Closed or bicycles prohibited' },

  'category.information.promenade': { ja: '遊歩道', en: 'Promenade' },
  'category.information.bicycle_parking': { ja: '駐輪場', en: 'Bike parking' },
  'category.information.repair': { ja: '修理・空気入れ', en: 'Repair / pump' },
  'category.information.water': { ja: '給水', en: 'Water' },
  'category.information.toilet': { ja: 'トイレ', en: 'Toilet' },
  'category.information.other': { ja: 'その他', en: 'Other' },
  'category.road.rough_surface': { ja: '路面が荒れている', en: 'Rough surface' },
  'category.road.bump': { ja: '段差・穴', en: 'Bump or pothole' },
  'category.road.gravel': { ja: '砂利・未舗装', en: 'Gravel or unpaved' },
  'category.road.steep': { ja: '急な坂', en: 'Steep hill' },
  'category.road.narrow': { ja: '道が狭い・交通量が多い', en: 'Narrow or busy' },
  'category.road.construction': { ja: '工事中', en: 'Roadworks' },
  'category.road.closed': { ja: '通行止め', en: 'Closed' },
  'category.road.other': { ja: 'その他', en: 'Other' },

  'pace.relaxed': { ja: 'ゆっくり', en: 'Leisurely' },
  'pace.normal': { ja: 'ふつう', en: 'Normal' },
  'pace.brisk': { ja: 'しっかり', en: 'Brisk' },
  'duration.lessThanMinute': { ja: '約1分未満', en: 'Under 1 min' },
  'duration.minutes': { ja: '約{minutes}分', en: 'About {minutes} min' },
  'duration.hours': { ja: '約{hours}時間', en: 'About {hours} hr' },
  'duration.hoursMinutes': { ja: '約{hours}時間{minutes}分', en: 'About {hours} hr {minutes} min' },

  'steps.defaultLabel': { ja: 'この作業の手順', en: 'Steps for this task' },
  'steps.current': { ja: '（現在の手順）', en: ' (current step)' },
  'steps.done': { ja: '（完了）', en: ' (done)' },
  'steps.route.start': { ja: '出発地点', en: 'Start' },
  'steps.route.end': { ja: '目的地', en: 'Destination' },
  'steps.route.confirm': { ja: '仕上げ', en: 'Finish' },
  'steps.road.stretch': { ja: '区間を選ぶ', en: 'Choose stretch' },
  'steps.road.write': { ja: '書いて投稿', en: 'Write and post' },
  'steps.info.place': { ja: '場所を選ぶ', en: 'Choose place' },
  'steps.info.write': { ja: '書いて投稿', en: 'Write and post' },
  'steps.ride.pick': { ja: '候補を選ぶ', en: 'Pick a candidate' },
  'steps.ride.write': { ja: '書いて投稿', en: 'Write and post' },

  'post.caption': { ja: '投稿', en: 'Post' },
  'post.roadTitle': { ja: '道路を投稿', en: 'Post a road' },
  'post.placeTitle': { ja: '場所を投稿', en: 'Post a place' },
  'post.steps': { ja: '投稿の手順', en: 'Posting steps' },
  'post.undo': { ja: '最後の点を戻す', en: 'Undo last point' },
  'post.confirmRoad': { ja: 'この区間で決定', en: 'Confirm this stretch' },
  'post.confirmPlace': { ja: 'この場所で投稿', en: 'Post this place' },
  'post.abandonRoad': { ja: '道路の投稿をやめて地図に戻る', en: 'Leave road posting and return to the map' },
  'post.abandonPlace': { ja: '場所の投稿をやめて地図に戻る', en: 'Leave place posting and return to the map' },

  // After-ride report (#60): a GPX track imported on this device is analysed
  // locally and the slow/stopped stretches become candidates for the existing
  // road report.
  'ride.caption': { ja: '走行後レポート', en: 'After-ride report' },
  'ride.title': { ja: '走行ログから投稿する', en: 'Post from your ride log' },
  'ride.importing': { ja: 'GPXを読み込み中…', en: 'Importing GPX…' },
  'ride.import': { ja: 'GPXを読み込む', en: 'Import GPX' },
  'ride.noCandidates': { ja: '候補が見つかりませんでした。別のGPXファイルを試してください。', en: 'No candidates found. Try another GPX file.' },
  'ride.count': { ja: '{count}件の候補があります', en: '{count} candidates' },
  'ride.hint': { ja: 'GPXファイルを読み込むと、走りにくかった区間の候補が表示されます。', en: 'Import a GPX file and the stretches that were hard to ride appear here.' },
  'ride.kindStop': { ja: '停止', en: 'Stopped' },
  'ride.kindSlow': { ja: '徐行', en: 'Slow' },
  'ride.meta': { ja: '{distance}・{duration}・平均{speed}km/h', en: '{distance} · {duration} · avg {speed} km/h' },
  'ride.select': { ja: 'この区間を選ぶ', en: 'Choose this stretch' },
  'ride.privacy': { ja: '軌跡はこの端末内でのみ処理され、選んだ候補だけが投稿されます。', en: 'The track is processed on this device only; only the candidate you pick is posted.' },
  'ride.close': { ja: '閉じる', en: 'Close' },

  'form.caption': { ja: '投稿内容', en: 'Report details' },
  'form.roadTitle': { ja: '道路の走りにくさを投稿', en: 'Report how hard a road is to ride' },
  'form.placeTitle': { ja: '場所の情報を投稿', en: 'Report a place' },
  'form.selectedPlace': { ja: '地図で選んだ場所', en: 'Place chosen on the map' },
  'form.selectedStretch': { ja: '地図で選んだ区間', en: 'Stretch chosen on the map' },
  // #65: the bare "stretch chosen on the map" line could not be checked against
  // what was actually tapped, so the form now states the length and the number
  // of chosen points next to it. Distance wording reuses distanceLabel.
  'form.stretchSummary': { ja: '約{distance}・{count}地点', en: 'About {distance} · {count} points' },
  // #72: the confirmation card under the location line — schematic preview
  // plus the exact endpoints, so a mis-tap is caught before posting.
  'form.previewRoad': { ja: '選んだ区間のプレビュー', en: 'Preview of the chosen stretch' },
  'form.previewPlace': { ja: '選んだ地点のプレビュー', en: 'Preview of the chosen place' },
  'form.previewEmpty': { ja: '地図でまだ選択されていません', en: 'Nothing selected on the map yet' },
  'form.coordsStretch': { ja: '始点 {start} ・終点 {end}', en: 'Start {start} · End {end}' },
  'form.coordsPlace': { ja: '座標 {coord}', en: 'Coordinates {coord}' },
  'form.difficulty': { ja: '走りにくさ', en: 'How hard to ride' },
  'form.reason': { ja: '気になる理由', en: 'Reason' },
  'form.choose': { ja: '選んでください', en: 'Choose' },
  'form.kind': { ja: '種類', en: 'Type' },
  'form.name': { ja: '名称（任意）', en: 'Name (optional)' },
  'form.namePlaceholder': { ja: '例：駅前屋根付き駐輪場', en: 'e.g. Covered bike parking by the station' },
  'form.notes': { ja: '補足（任意）', en: 'Notes (optional)' },
  'form.notesInfo': { ja: '利用時間、料金など', en: 'Opening hours, fees, etc.' },
  'form.notesRoad': { ja: 'どこが危ないか、時間帯など', en: 'What is dangerous, time of day, etc.' },
  'form.domestic': { ja: '投稿できるのは日本国内からです。位置情報は地図の表示位置移動にのみ使用し、投稿・確認資格の判定には使いません。', en: 'Posting is accepted only from within Japan. Location is used only to move the map view; it is not used to decide who may post or confirm.' },
  'form.captcha': { ja: 'hCaptcha 認証', en: 'hCaptcha check' },
  'form.captchaMissing': { ja: 'サイトキーが未設定のため、投稿できません。', en: 'The site key is not configured, so posting is unavailable.' },
  'form.captchaFailed': { ja: 'hCaptcha 認証に失敗しました。もう一度お試しください。', en: 'hCaptcha verification failed. Try again.' },
  'form.captchaRequired': { ja: 'hCaptcha 認証を完了してください。', en: 'Complete the hCaptcha check.' },
  'form.captchaNoKey': { ja: 'hCaptcha のサイトキーが未設定のため投稿できません。管理者にお問い合わせください。', en: 'The hCaptcha site key is missing, so posting is unavailable. Contact the administrator.' },
  'form.chooseDifficulty': { ja: '走りにくさと理由を選んでください。', en: 'Choose how hard the road is to ride and why.' },
  'form.failed': { ja: '送信に失敗しました。', en: 'Sending failed.' },
  'form.submitting': { ja: '投稿中…', en: 'Posting…' },
  'form.submit': { ja: '投稿する', en: 'Post' },

  'legend.label': { ja: '地図の凡例', en: 'Map legend' },
  'legend.filterShow': { ja: '{level}を地図に表示中。押すと隠します。', en: 'Showing {level} on the map. Press to hide.' },
  'legend.filterHide': { ja: '{level}は地図で非表示。押すと表示します。', en: '{level} is hidden on the map. Press to show.' },
  'legend.filterNote': { ja: '{count}段階を地図から隠しています（未報告ではありません）', en: '{count} levels hidden on the map (not unreported)' },
  'legend.filterClear': { ja: 'すべて表示', en: 'Show all' },
  'legend.scale': { ja: '走りにくさの5段階', en: 'Five report levels' },
  'legend.details': { ja: '詳しく', en: 'Details' },
  'legend.information': { ja: '駐輪場などの便利情報', en: 'Useful places such as bike parking' },
  'legend.dotted': { ja: '点線はまだ確認が少ない情報です。', en: 'Dotted lines have few confirmations yet.' },
  'legend.source': { ja: '出典: © OpenStreetMap contributors（ODbL）ほか公開データ。通信していない範囲は判定に含まれません。走行可否は現地で確認してください。', en: 'Source: © OpenStreetMap contributors (ODbL) and other open data. Areas without network coverage are not judged. Check rideability on site.' },
  'legend.dev': { ja: '開発中', en: 'In development' },
  'legend.reference': { ja: '自転車レーン参照', en: 'Bicycle lane reference' },
  'legend.referenceNote': { ja: '自転車通行区分をOSMから重ねます（報告の5色とは別体系）。', en: 'Overlays bicycle infrastructure from OSM (separate from the five report colours).' },
  'legend.coverage': { ja: '情報カバレッジ', en: 'Report coverage' },
  'legend.coverageNote': { ja: '約1.1km角で塗ります。外部へは通信しません。', en: 'Paints ~1.1 km squares. No network requests.' },
  'legend.coverageEmpty': { ja: '色のない所は未投稿または未読込の範囲です。', en: 'Uncoloured areas are unreported or not loaded.' },
  // The 👍/✗ chips reuse the report colour slots, so they sit in the same key
  // list; the note carries the one gesture both of them share.
  'legend.reactionGood': { ja: '👍 いい道（自分も走りたい道）', en: '👍 Good road (one I would ride too)' },
  'legend.reactionBlocked': { ja: '✗ 通れない道', en: '✗ Blocked road' },
  'legend.reactionNote': { ja: '地図上の道を長押し→ドラッグで範囲を決め、👍（いい道）または✗（通れない）を付けられます。同じ絵文字をもう一度押すと取り消せます。', en: 'Press and hold a road on the map, drag to choose the stretch, then add 👍 (good) or ✗ (blocked). Press the same emoji again to undo.' },
  'reference.loading': { ja: '参照データを取得中…', en: 'Loading reference data…' },
  'reference.showing': { ja: '表示中 {count}件（OSM {osm}{extra}）{detail}{truncated}・24時間で期限切れ', en: 'Showing {count} (OSM {osm}{extra}){detail}{truncated} · expires in 24 hours' },
  'reference.extra': { ja: '・公開データ {count}', en: ' · open data {count}' },
  'reference.detailFull': { ja: '・歩行者自転車道まで含む', en: ' · incl. shared paths' },
  'reference.truncated': { ja: '・範囲内が多いため一部のみ表示', en: ' · partial: too many in range' },
  'reference.empty': { ja: 'この範囲のデータは未取得です', en: 'No data has been loaded for this area' },
  'reference.zoomedOut': { ja: 'もっとズームイン(14以上)すると表示します', en: 'Zoom in further (14 or more) to show data' },
  'reference.tooWide': { ja: '範囲が広すぎます。拡大してください', en: 'The area is too wide. Zoom in.' },
  'reference.error': { ja: '参照の取得に失敗しました{detail}。地図を動かすと再試行します', en: 'Could not load the reference data{detail}. Move the map to try again.' },
  'reference.errorDetail': { ja: '（{message}）', en: ' ({message})' },
  'reference.idle': { ja: '地図を動かすと取得します', en: 'Move the map to load it' },
  'reference.publicSource': { ja: '自治体等オープンデータ', en: 'Public open data' },
  'reference.fetchFailed': { ja: '拡張データの取得に失敗しました(HTTP {status})', en: 'Could not fetch the extended data (HTTP {status})' },
  'reference.aborted': { ja: '自転車参照の取得を中止しました', en: 'Reference fetch cancelled' },
  'reference.rateLimited': { ja: '混雑しています(HTTP 429)。少し待って再試行してください', en: 'The service is busy (HTTP 429). Wait a moment and try again.' },
  'reference.unreachable': { ja: '接続できませんでした({endpoint}への到達失敗)', en: 'Could not connect (failed to reach {endpoint})' },
  'reference.timeout': { ja: '応答がタイムアウトしました(HTTP {status})。範囲を狭めて再試行してください', en: 'The response timed out (HTTP {status}). Narrow the area and try again.' },
  'reference.httpFailed': { ja: '取得に失敗しました(HTTP {status})', en: 'Request failed (HTTP {status})' },
  'reference.badFormat': { ja: '応答の形式が正しくありません', en: 'The response format is invalid' },
  'reference.fetchFailedGeneric': { ja: '取得に失敗しました', en: 'Request failed' },
  'reference.osmFailedStatic': { ja: '（OSMのみ失敗・静的データを表示）', en: ' (OSM failed; static data shown)' },
  'reference.groupRoute': { ja: '公認ルート', en: 'Official route' },
  'reference.groupDedicated': { ja: '専用道・分離', en: 'Separated path' },
  'reference.groupLane': { ja: '車道レーン・整備区間', en: 'Road lane / improved section' },
  'reference.groupShared': { ja: '共用・矢羽根', en: 'Shared / sharrow' },
  'reference.kindDedicated': { ja: '自転車専用道', en: 'Cycle track' },
  'reference.kindTrack': { ja: '自転車道(縁石等で分離)', en: 'Separated cycleway' },
  'reference.kindLane': { ja: '自転車レーン', en: 'Bike lane' },
  'reference.kindShared': { ja: '矢羽根・共用表示', en: 'Sharrow / shared lane' },
  'reference.kindSharedPath': { ja: '自転車歩行者道', en: 'Shared pedestrian and cycle path' },
  'reference.kindBicycleRoad': { ja: '自転車用道路', en: 'Bicycle road' },
  'reference.kindRoute': { ja: '自転車ルート(公認)', en: 'Official cycle route' },
  'reference.kindExtra': { ja: '整備区間(自治体等)', en: 'Improved section (public data)' },
  'reference.kindOther': { ja: '自転車通行可', en: 'Bicycles permitted' },
  'reference.bothSides': { ja: '両側', en: 'both sides' },
  'reference.leftSide': { ja: '左側', en: 'left side' },
  'reference.rightSide': { ja: '右側', en: 'right side' },
  'reference.twoWayBikes': { ja: '自転車は双方向可', en: 'two-way for bicycles' },
  'reference.oneWay': { ja: '一方通行', en: 'one-way' },
  'reference.twoWay': { ja: '双方向', en: 'two-way' },

  'map.reportInfo': { ja: '地図上の情報: {name}', en: 'Map information: {name}' },
  'map.reportRoad': { ja: '地図上の道路: {level}', en: 'Map road: {level}' },
  'map.attribution': { ja: '地図の出典を表示', en: 'Show map attribution' },
  'map.label': { ja: '地図', en: 'Map' },
  'map.zoomIn': { ja: '拡大', en: 'Zoom in' },
  'map.zoomOut': { ja: '縮小', en: 'Zoom out' },
  // Placing a point used to require a pointer, which left both posting and the
  // route planner unfinished for a keyboard or switch-control rider.
  'map.crosshairToggle': { ja: 'キーボードで地図上に置く', en: 'Place a point with the keyboard' },
  'map.crosshairActive': { ja: 'キーボードで置く: オン', en: 'Keyboard placement: on' },
  'map.crosshairHint': { ja: '矢印キーで地図を移動、Shift+矢印で大きく移動、Enterで中央の地点を置きます。Escで終了します。', en: 'Arrow keys move the map, Shift+arrows move further, Enter places a point at the centre. Esc exits.' },
  'map.unsupported': { ja: 'この環境では地図を表示できません。ブラウザを更新するか、WebGLが有効な環境でお試しください。', en: 'The map cannot be shown here. Update your browser or use one with WebGL enabled.' },
  'map.failed': { ja: '地図を取得できませんでした。通信環境を確認してください。', en: 'Could not load the map. Check your connection.' },
  // The first paint used to be a grey field with no signal at all (#54): the
  // loading card says the map is on its way, and the failed card offers the
  // retry instead of leaving a dead map behind.
  'map.loading': { ja: '地図を読み込んでいます…', en: 'Loading the map…' },
  'map.reload': { ja: '再読み込み', en: 'Reload' },
  'map.point': { ja: 'ポイント{number}', en: 'Point {number}' },
  'map.flagSent': { ja: '通報を受け付けました', en: 'Report received' },
  'map.flag': { ja: 'この投稿を通報', en: 'Report this post' },
  'map.flagFalse': { ja: '虚偽・古い情報', en: 'False or outdated' },
  'map.flagWrongPlace': { ja: '誤った場所', en: 'Wrong place' },
  'map.flagInappropriate': { ja: '不適切な内容', en: 'Inappropriate content' },
  'map.flagPersonal': { ja: '個人情報・権利侵害', en: 'Personal data or rights' },
  'map.flagDuplicate': { ja: '重複・スパム', en: 'Duplicate or spam' },
  'map.helpful': { ja: '♡ 役に立った {count}', en: '♡ Helpful {count}' },
  'map.confirmed': { ja: '✓ 確認済み', en: '✓ Confirmed' },
  'map.unconfirmed': { ja: '△ 未確認', en: '△ Unconfirmed' },
  'map.checking': { ja: '確認中…', en: 'Confirming…' },
  'map.confirmedSent': { ja: '確認を反映しました', en: 'Confirmation added' },
  'map.confirmationOf': { ja: '（{count}/3）', en: ' ({count}/3)' },
  'map.stillTrue': { ja: '今もこの情報どおり', en: 'Still accurate' },
  // 快適 needs its own verb: asking a rider to vouch that a road is still
  // 「この情報どおり」 reads oddly for a report that says nothing is wrong.
  'map.stillComfortable': { ja: '今も快適', en: 'Still comfortable' },
  // The trust model, said where the decision is made. It used to live only in
  // documentation the app never linked.
  'map.confirmModel': { ja: '3件の確認で「確認済み」になります。確認は30日で失効します。', en: 'Three confirmations mark a report verified. Confirmations expire after 30 days.' },
  'map.recent': { ja: '直近の報告では「{level}」', en: 'A recent report said “{level}”' },
  'map.stretchCount': { ja: 'この区間の投稿 {count}件', en: 'Posts in this stretch: {count}' },
  'map.postedAt': { ja: '投稿日: {date}', en: 'Posted: {date}' },
  'map.lastConfirmed': { ja: '最終確認: {age}', en: 'Last confirmed: {age}' },
  'map.referenceTest': { ja: '参考表示(テスト)・{kind}', en: 'Reference (beta) · {kind}' },
  'map.referenceCheck': { ja: '走行可否は現地の標識・路面表示で確認してください。', en: 'Check rideability against signs and road markings on site.' },
  'map.fetched': { ja: '・取得 {when}', en: ' · fetched {when}' },
  'map.attributionSource': { ja: '出典: {source}', en: 'Source: {source}' },
  'map.osmAttribution': { ja: '出典: © OpenStreetMap contributors (ODbL)', en: 'Source: © OpenStreetMap contributors (ODbL)' },
  'map.sourcePublic': { ja: '自治体等の公開オープンデータをもとにした参考表示です。整備状況は資料作成時点のものです。', en: 'Reference based on open data from local authorities; conditions are as of the source material.' },
  'map.sourceRoute': { ja: 'OSMの公認自転車ルート(rte=bicycle)をもとにした参考表示です。', en: 'Reference based on an OSM official bicycle route (rte=bicycle).' },
  'map.sourceTags': { ja: 'OpenStreetMapの自転車インフラタグをもとにした参考表示です。', en: 'Reference based on OpenStreetMap bicycle infrastructure tags.' },
  'map.width': { ja: '幅員{value}', en: 'width {value}' },

  // 道のリアクション（👍 good / ✗ blocked）の文言。長押し→ドラッグ→ピッカーの
  // 一連の操作と、区間ポップアップ・トースト・自分のバッジで使う。
  'reaction.picker.title': { ja: 'この区間にリアクション', en: 'React to this stretch' },
  'reaction.picker.good': { ja: '👍 いい道', en: '👍 Good road' },
  'reaction.picker.blocked': { ja: '✗ 通れない', en: '✗ Blocked' },
  'reaction.picker.goodAria': { ja: 'この区間を「いい道」にする。すでに自分が付けている場合は取り消し', en: 'Mark this stretch as good. Undo if it is already yours' },
  'reaction.picker.blockedAria': { ja: 'この区間を「通れない」にする。すでに自分が付けている場合は取り消し', en: 'Mark this stretch as blocked. Undo if it is already yours' },
  'reaction.picker.hint': { ja: '同じ絵文字でもう一度押すと取り消し、もう一方で付け替えます', en: 'Press the same emoji again to undo, the other to switch' },
  'reaction.toast.good': { ja: '👍を付けました', en: '👍 added' },
  'reaction.toast.blocked': { ja: '✗を付けました', en: '✗ added' },
  'reaction.toast.cancelled': { ja: 'リアクションを取り消しました', en: 'Reaction removed' },
  'reaction.toast.swapped': { ja: 'リアクションを付け替えました', en: 'Reaction changed' },
  'reaction.toast.error': { ja: 'リアクションを送信できませんでした。時間をおいて再度お試しください。', en: 'Could not send the reaction. Try again later.' },
  'reaction.toast.needRoad': { ja: '道路の上で長押ししてください', en: 'Press and hold on a road' },
  'reaction.drag.hint': { ja: 'ドラッグで範囲を決める', en: 'Drag to set the range' },
  'reaction.drag.length': { ja: '約{distance}', en: 'about {distance}' },
  'reaction.popup.title': { ja: 'この区間のリアクション', en: 'Reactions on this stretch' },
  'reaction.popup.goodCount': { ja: '👍 {count}件', en: '👍 {count}' },
  'reaction.popup.blockedCount': { ja: '✗ {count}件', en: '✗ {count}' },
  'reaction.popup.recent': { ja: '直近30日 {count}件', en: '{count} in the last 30 days' },
  'reaction.popup.addGood': { ja: '自分も👍', en: 'I agree 👍' },
  'reaction.popup.addBlocked': { ja: '✗ 通れない', en: '✗ Blocked' },
  'reaction.popup.cancel': { ja: '自分のリアクションを取り消す', en: 'Remove my reaction' },
  'reaction.popup.sending': { ja: '送信中…', en: 'Sending…' },
  'reaction.badge.aria': { ja: '自分のリアクション {emoji}', en: 'My reaction {emoji}' },
  'reaction.crosshairHint': { ja: '矢印キーで地図を移動、Shift+矢印で大きく移動、Enterで中央の道路にリアクションを付けます。Escで終了します。', en: 'Arrow keys move the map, Shift+arrows move further, Enter reacts to the road at the centre. Esc exits.' },

  // 「近くの人気の道」パネル（👍のみ・半径5km・最大20件）。文言は近くの報告パネルと
  // 同じ語彙（半径・基準・件数）で揃え、空状態だけ👍に言及する。
  'popular.title': { ja: '近くの人気の道', en: 'Popular nearby roads' },
  'popular.noOrigin': { ja: '地図の中心を取得しています…', en: 'Finding the map centre…' },
  'popular.loading': { ja: '人気の道を読み込んでいます…', en: 'Loading popular roads…' },
  'popular.empty': { ja: 'この範囲に👍の付いた道はありません', en: 'No 👍 roads in this area' },
  'popular.meta': { ja: '半径{radius}km・基準: {basis}・👍のみ', en: 'Within {radius} km · from {basis} · 👍 only' },
  'popular.count': { ja: '{count}件', en: '{count}' },
  'popular.glyph': { ja: '👍', en: '👍' },
  'popular.rowCount': { ja: '👍 {count}件', en: '👍 {count}' },
  'popular.recent': { ja: '直近30日 {count}件', en: '{count} in the last 30 days' },

  'nearby.title': { ja: '近くの報告', en: 'Nearby reports' },
  'nearby.noOrigin': { ja: '地図の中心を取得しています…', en: 'Finding the map centre…' },
  'nearby.loading': { ja: '情報を読み込んでいます…', en: 'Loading reports…' },
  'nearby.empty': { ja: 'この範囲に報告はありません', en: 'No reports in this area' },
  'nearby.emptyNearest': { ja: 'この範囲に報告はありません。最寄りの報告は約{distance}先です', en: 'No reports in this area — the nearest report is about {distance} away' },
  'nearby.emptyNearestGo': { ja: '最寄りの報告を見る', en: 'Show the nearest report' },
  'nearby.meta': { ja: '半径{radius}km・基準: {basis}・最大{limit}件', en: 'Within {radius} km · from {basis} · up to {limit}' },
  'nearby.basisHere': { ja: '現在地', en: 'your location' },
  'nearby.basisCenter': { ja: '地図の中心', en: 'the map centre' },
  'nearby.count': { ja: '{count}件', en: '{count}' },
  'nearby.infoFallback': { ja: '便利情報', en: 'Useful place' },
  'nearby.roadFallback': { ja: '道路', en: 'Road' },
  'nearby.lastConfirmed': { ja: '最終確認 {age}・{distance}', en: 'Last confirmed {age} · {distance}' },
  'nearby.here': { ja: 'この地点', en: 'this spot' },
  'nearby.lastConfirmedHere': { ja: '最終確認 {age}', en: 'Last confirmed {age}' },

  'trial.caption': { ja: '03 — 地図試作', en: '03 — Map prototype' },
  'trial.back': { ja: '地図に戻る', en: 'Back to the map' },
  'trial.mapLabel': { ja: '地図試作', en: 'Map prototype' },
  'trial.loading': { ja: '試作地図を読み込んでいます…', en: 'Loading the prototype map…' },
  'trial.unsupported': { ja: 'この環境ではWebGL地図を表示できません。', en: 'The WebGL map cannot be shown in this environment.' },
  'trial.failed': { ja: '試作地図を取得できませんでした。接続を確認してください。', en: 'Could not load the prototype map. Check your connection.' },

  'gpx.noRoute': { ja: 'GPXにできるルート座標がありません', en: 'There are no route coordinates to export as GPX' },
  'gpx.notGpx': { ja: 'GPXファイルとして読み込めませんでした', en: 'This file could not be read as GPX' },
  'gpx.noPoints': { ja: 'GPXの中に読み込める点がありませんでした', en: 'No usable points were found in the GPX file' },
  'gpx.tooLong': { ja: 'ルートが長すぎます。50点・1km間隔に収まる範囲で読み込んでください', en: 'This route is too long. Import one that fits 50 points at 1 km spacing.' },
  'share.noPoints': { ja: '共有できる点がありません', en: 'There are no points to share' },
  'share.badLink': { ja: '共有リンクの形式が正しくありません', en: 'This share link is malformed' },
  'share.spacing': { ja: '共有されたルートは点の間隔が1kmを超えているため開けません', en: 'This shared route has points more than 1 km apart, so it cannot be opened' },
  'storage.offline': { ja: 'サーバーに接続できませんでした。時間をおいて再度お試しください。', en: 'Could not reach the server. Try again later.' },
  'storage.loadFailed': { ja: 'レポートの取得に失敗しました', en: 'Could not load reports' },
  'storage.submitFailed': { ja: 'レポート送信に失敗しました', en: 'Could not send the report' },
  'storage.confirmFailed': { ja: '確認に失敗しました', en: 'Could not confirm the report' },
  'storage.reportNotFound': { ja: '投稿が見つかりません', en: 'Report not found' },
  'storage.flagFailed': { ja: '通報に失敗しました', en: 'Could not send the flag' },
  'storage.sendFailed': { ja: '送信に失敗しました', en: 'Could not send' },
  'storage.infoNotFound': { ja: '情報が見つかりません', en: 'Information not found' },
  'storage.flagsFailed': { ja: '通報一覧の取得に失敗しました', en: 'Could not load the flag queue' },
  'storage.moderationFailed': { ja: '管理操作に失敗しました', en: 'Moderation failed' },
}

let currentLanguage: string = DEFAULT_LANGUAGE

/** `ja`, `ja-JP`, `en-US` → `ja` / `en`; anything else → null. */
// Every message key the app ships. Exported so a test can prove that a key
// written in a component exists in both languages: a typo in one `t('…')`
// renders the raw key to the visitor (the empty-state card once shipped
// `mapActions.information`), and nothing else in the build catches it.
export function messageKeys() {
  return Object.keys(MESSAGES)
}

export function normalizeLanguage(value: unknown): Language | null {
  if (typeof value !== 'string') return null
  const tag = value.toLowerCase()
  if (tag.startsWith('ja')) return 'ja'
  if (tag.startsWith('en')) return 'en'
  return null
}

export function getLanguage(): string {
  return currentLanguage
}

export function setLanguage(language: string): string {
  currentLanguage = normalizeLanguage(language) || DEFAULT_LANGUAGE
  return currentLanguage
}

export function writeLanguage(language: string): string {
  const next = setLanguage(language)
  try { localStorage.setItem(STORAGE_KEY, next) } catch { /* Storage may be unavailable. */ }
  return next
}

function readStoredLanguage(): string | null {
  try { return localStorage.getItem(STORAGE_KEY) } catch { return null }
}

/**
 * URL path first when no explicit choice exists (so /en/ opens in English and
 * crawlers see the English document), then the saved choice, then the system
 * language. An explicit switch beats the path: a visitor who chose Japanese on
 * /en/ keeps Japanese on reload.
 */
export function detectLanguage({ pathname, stored, languages }: { pathname?: string; stored?: string | null; languages?: string[] } = {}): Language {
  const saved = stored === undefined ? readStoredLanguage() : stored
  const chosen = normalizeLanguage(saved)
  if (chosen) return chosen
  const path = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '')
  if (/^\/en(?:\/|$)/.test(path)) return 'en'
  const list = languages ?? (typeof navigator !== 'undefined'
    ? (navigator.languages || [navigator.language])
    : [])
  for (const tag of list) {
    const language = normalizeLanguage(tag)
    if (language) return language
  }
  return DEFAULT_LANGUAGE
}

export function translate(key: string, params: Record<string, unknown> = {}, language: string = currentLanguage): string {
  const entry = MESSAGES[key]
  const template = entry ? (entry[language as Language] ?? entry.ja) : key
  return template.replace(/\{(\w+)\}/g, (match: string, name: string) => (params[name] == null ? match : String(params[name])))
}

/** Bound translation: `t('key', { count })` in the current language. */
export function t(key: string, params: Record<string, unknown> = {}, language: string = currentLanguage): string {
  return translate(key, params, language)
}

/** Japanese message, used as the default of the pure helpers node:test calls. */
export function ja(key: string, params: Record<string, unknown> = {}): string {
  return translate(key, params, 'ja')
}

export function intlLocale(language: string = currentLanguage): string {
  return language === 'en' ? 'en-US' : 'ja-JP'
}

export function formatNumber(value: unknown, options: Intl.NumberFormatOptions = {}, language: string = currentLanguage): string {
  const number = Number(value)
  if (!Number.isFinite(number)) return '—'
  return new Intl.NumberFormat(intlLocale(language), {
    minimumFractionDigits: options.minimumFractionDigits ?? 0,
    maximumFractionDigits: options.maximumFractionDigits ?? 0,
  }).format(number)
}

export function formatDate(value: string | number | Date, language: string = currentLanguage): string {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat(intlLocale(language), { year: 'numeric', month: 'numeric', day: 'numeric' }).format(date)
}

export function formatDateTime(value: string | number | Date, language: string = currentLanguage): string {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat(intlLocale(language), {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date)
}

// Time of day only (sunset, arrival estimate); the locale picks 24h vs 12h.
export function formatTime(value: string | number | Date, language: string = currentLanguage): string {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat(intlLocale(language), { hour: '2-digit', minute: '2-digit' }).format(date)
}
