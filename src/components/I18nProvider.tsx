import { createContext, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import { translate } from '../lib/i18n.ts'
import type { Language } from '../lib/types.ts'

/** What every consumer gets from useI18n(): the active language and a bound translator. */
export interface I18nContextValue {
  language: Language
  t: (key: string, params?: Record<string, unknown>) => string
}

// The language lives in one context so a switch re-renders every label at
// once. Kept out of i18n.js so the dictionary (and the pure helpers node:test
// imports) stay free of React.
const I18nContext = createContext<I18nContextValue | null>(null)

// Components rendered outside a provider (the trial page renders its own
// shell) still need a usable t().
const FALLBACK: I18nContextValue = { language: 'ja', t: (key, params) => translate(key, params, 'ja') }

interface I18nProviderProps {
  language: Language
  children: ReactNode
}

export function I18nProvider({ language, children }: I18nProviderProps) {
  const value = useMemo<I18nContextValue>(() => ({
    language,
    t: (key, params) => translate(key, params, language),
  }), [language])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext) || FALLBACK
}
