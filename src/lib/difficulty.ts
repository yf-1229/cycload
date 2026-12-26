import type { DifficultyLevelInfo } from './types.ts'

export const DIFFICULTY_LEVELS: DifficultyLevelInfo[] = [
  { value: 0, labelKey: 'difficulty.0.label', descriptionKey: 'difficulty.0.description', color: '#16803c' },
  { value: 1, labelKey: 'difficulty.1.label', descriptionKey: 'difficulty.1.description', color: '#eab308' },
  { value: 2, labelKey: 'difficulty.2.label', descriptionKey: 'difficulty.2.description', color: '#ea6a0a' },
  { value: 3, labelKey: 'difficulty.3.label', descriptionKey: 'difficulty.3.description', color: '#dc2626' },
  { value: 4, labelKey: 'difficulty.4.label', descriptionKey: 'difficulty.4.description', color: '#111111' },
]

export const difficultyInfo = (value: number | string | null | undefined): DifficultyLevelInfo =>
  DIFFICULTY_LEVELS[Math.max(0, Math.min(4, Math.round(Number(value) || 0)))]
