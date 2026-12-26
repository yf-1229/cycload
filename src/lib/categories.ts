// Category labels are prompt/data content: the Worker sends them to Jev with a
// report, so their wording does not follow the UI language. The UI renders
// `*_CATEGORY_KEYS` instead, which map the same slugs to the dictionary; the
// stored slug therefore never changes.
export const INFORMATION_CATEGORIES = {
  promenade: '遊歩道',
  bicycle_parking: '駐輪場',
  repair: '修理・空気入れ',
  water: '給水',
  toilet: 'トイレ',
  other: 'その他',
}

export const ROAD_CATEGORIES = {
  rough_surface: '路面が荒れている',
  bump: '段差・穴',
  gravel: '砂利・未舗装',
  steep: '急な坂',
  narrow: '道が狭い・交通量が多い',
  construction: '工事中',
  closed: '通行止め',
  other: 'その他',
}

export const INFORMATION_CATEGORY_KEYS = {
  promenade: 'category.information.promenade',
  bicycle_parking: 'category.information.bicycle_parking',
  repair: 'category.information.repair',
  water: 'category.information.water',
  toilet: 'category.information.toilet',
  other: 'category.information.other',
}

export const ROAD_CATEGORY_KEYS = {
  rough_surface: 'category.road.rough_surface',
  bump: 'category.road.bump',
  gravel: 'category.road.gravel',
  steep: 'category.road.steep',
  narrow: 'category.road.narrow',
  construction: 'category.road.construction',
  closed: 'category.road.closed',
  other: 'category.road.other',
}
