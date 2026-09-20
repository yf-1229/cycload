export const DIFFICULTY_LEVELS = [
  { value: 0, label: '快適', description: '問題なく走れる', color: '#16803c' },
  { value: 1, label: '注意', description: '少し気をつける', color: '#eab308' },
  { value: 2, label: '避けたい', description: '不慣れなら別ルート', color: '#ea6a0a' },
  { value: 3, label: '押し歩き', description: '乗って通るのは危険', color: '#dc2626' },
  { value: 4, label: '通れない', description: '通行止め・自転車禁止', color: '#111111' },
]

export const difficultyInfo = (value) => DIFFICULTY_LEVELS[Math.max(0, Math.min(4, Math.round(Number(value) || 0)))]
