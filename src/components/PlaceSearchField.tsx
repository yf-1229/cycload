import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { searchPlaces } from '../lib/storage.ts'
import type { PlaceResult } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'

export interface PlaceResultAction {
  /** Full verb, also the button's accessible name; the sheet owns the wording. */
  label: string
  /** Compact verb shown at ≤600px, the way .map-action swaps to .label-short. */
  shortLabel: string
  onAction: (result: PlaceResult) => void
}

interface PlaceSearchFieldProps {
  label: string
  placeholder?: string
  /** The verb on each result row; the sheet decides what "here" means. */
  selectLabel: string
  resultsLabel: string
  disabled?: boolean
  /** Why the field is disabled, shown in the field's own status region. */
  disabledReason?: string
  autoFocus?: boolean
  onSelect: (result: PlaceResult) => void
  /** Extra per-result actions (the search sheet's "route from/to here", #77).
   *  When absent the row renders exactly as before. */
  resultActions?: PlaceResultAction[]
}

// The one place-search field, shared by the PlaceSearch sheet and the route
// planner's start/destination inputs (#64): the browser never calls a geocoder
// directly — every query goes through searchPlaces (Worker proxy, capped) —
// and a changed input aborts the in-flight request and clears stale results
// and errors so they cannot read as a verdict on the new text (#55). Each
// instance owns its own role="status" region, its own abort controller and its
// own 44px result rows, so two fields on one sheet never share announcements.
export default function PlaceSearchField({
  label,
  placeholder,
  selectLabel,
  resultsLabel,
  disabled = false,
  disabledReason = '',
  autoFocus = false,
  onSelect,
  resultActions,
}: PlaceSearchFieldProps) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('idle')
  const [results, setResults] = useState<PlaceResult[]>([])
  const [message, setMessage] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef<AbortController | null>(null)
  const statusId = useId()
  const inputId = useId()

  useEffect(() => { if (autoFocus) inputRef.current?.focus() }, [autoFocus])
  useEffect(() => () => requestRef.current?.abort(), [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = query.trim()
    if (value.length < 2) return
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    setStatus('loading')
    setMessage('')
    try {
      const data = await searchPlaces(value, { signal: controller.signal })
      if (controller.signal.aborted) return
      if (data.demo) {
        setResults([])
        setStatus('demo')
        setMessage(t('search.demo'))
        return
      }
      setResults(data.results)
      setStatus(data.results.length === 0 ? 'empty' : 'ready')
      setMessage(data.results.length === 0 ? t('search.empty') : '')
    } catch (error) {
      if (controller.signal.aborted) return
      setResults([])
      setStatus('error')
      // Call-site cast: catch variables are unknown under strict; the lib throws Errors.
      setMessage((error as Error)?.message || t('search.error'))
    }
  }

  return <div className="place-search-field">
    <form className="place-search-form" onSubmit={submit}>
      <label className="field-label" htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        ref={inputRef}
        className="field"
        type="search"
        value={query}
        disabled={disabled}
        onChange={(event) => {
          setQuery(event.target.value)
          // A stale error or result list must not stay up after the input
          // changed: it would read as a verdict on the new text (#55). The
          // in-flight request is aborted for the same reason — its answer
          // belongs to the old query and would repopulate the list.
          requestRef.current?.abort()
          requestRef.current = null
          setStatus('idle')
          setResults([])
          setMessage('')
        }}
        placeholder={placeholder}
        autoComplete="off"
        enterKeyHint="search"
        maxLength={80}
        aria-describedby={statusId}
      />
      <button className="intro-primary place-search-submit" type="submit" disabled={disabled || query.trim().length < 2 || status === 'loading'}>{status === 'loading' ? t('search.loading') : t('search.submit')}</button>
    </form>
    {/* Its own live region: a sheet hosting several fields must not re-announce
        every field's results when one of them changes. */}
    <p className="map-search-status" id={statusId} role="status" aria-live="polite">{disabled ? disabledReason : message}</p>
    {results.length > 0 && <ul className="place-search-list" aria-label={resultsLabel}>
      {results.map((result) => <li key={`${result.lat},${result.lng},${result.name}`}>
        <div className="place-search-row">
          <button type="button" className="place-search-select" onClick={() => {
            // Choosing a result closes the list so the stale candidates cannot be
            // picked again; the query text stays in the field (#64).
            setResults([])
            setStatus('idle')
            setMessage('')
            onSelect(result)
          }}>
            <span>{result.name}</span>
            <small>{selectLabel}</small>
          </button>
          {resultActions && resultActions.length > 0 && <span className="place-search-actions">
            {resultActions.map((action) => <button
              key={action.label}
              type="button"
              className="place-search-action"
              aria-label={action.label}
              onClick={() => {
                // Same close-the-list rule as the select button: the candidates
                // belong to the query still in the field.
                setResults([])
                setStatus('idle')
                setMessage('')
                action.onAction(result)
              }}
            >
              <span className="label-full">{action.label}</span>
              <span className="label-short">{action.shortLabel}</span>
            </button>)}
          </span>}
        </div>
      </li>)}
    </ul>}
  </div>
}
