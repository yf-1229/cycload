import { createContext, useContext, useMemo } from 'react'
import { translate } from '../lib/i18n.js'

// The language lives in one context so a switch re-renders every label at
// once. Kept out of i18n.js so the dictionary (and the pure helpers node:test
// imports) stay free of React.
const I18nContext = createContext(null)

// Components rendered outside a provider (the trial page renders its own
// shell) still need a usable t().
const FALLBACK = { language: 'ja', t: (key, params) => translate(key, params, 'ja') }

export function I18nProvider({ language, children }) {
  const value = useMemo(() => ({
    language,
    t: (key, params) => translate(key, params, language),
  }), [language])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  return useContext(I18nContext) || FALLBACK
}
