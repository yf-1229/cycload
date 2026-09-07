export const DIFFICULTY_LEVELS = [
  { value: 0, label: '0', description: '通りやすい', color: '#16803c' },
  { value: 1, label: '1', description: '少し通りにくい', color: '#eab308' },
  { value: 2, label: '2', description: '通りにくい', color: '#ea6a0a' },
  { value: 3, label: '3', description: 'とても通りにくい', color: '#dc2626' },
  { value: 4, label: '✕', description: '自転車通行不可', color: '#111111' },
]

export const difficultyInfo = (value) => DIFFICULTY_LEVELS[Math.max(0, Math.min(4, Math.round(Number(value) || 0)))]
