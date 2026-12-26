import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { searchPlaces } from '../lib/storage.ts'
import type { PlaceResult } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'

interface PlaceSearchProps {
  onClose: () => void
  onSelect: (result: PlaceResult) => void
}

// Place search exists because the map cannot be navigated without a pointer and
// because coverage is sparse: "get me to my ward" is the first thing a rider
// needs, and panning there blind is not an answer. It is a sheet in the same
// corner as every other task, with one field, one result list and one exit.
export default function PlaceSearch({ onClose, onSelect }: PlaceSearchProps) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('idle')
  const [results, setResults] = useState<PlaceResult[]>([])
  const [message, setMessage] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef<AbortController | null>(null)
  const statusId = useId()
  const headingId = useId()

  useEffect(() => { inputRef.current?.focus() }, [])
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

  return <section className="intro-card place-search" aria-labelledby={headingId}>
    <div className="intro-top">
      <p className="bh-caption">{t('search.caption')}</p>
      <div className="intro-top-actions">
        <button className="intro-close" onClick={onClose} aria-label={t('common.close')}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
      </div>
    </div>
    <h2 id={headingId}>{t('search.title')}</h2>
    <form className="place-search-form" onSubmit={submit}>
      <label className="field-label" htmlFor={`${statusId}-q`}>{t('search.label')}</label>
      <input
        id={`${statusId}-q`}
        ref={inputRef}
        className="field"
        type="search"
        value={query}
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
        placeholder={t('search.placeholder')}
        autoComplete="off"
        enterKeyHint="search"
        maxLength={80}
        aria-describedby={statusId}
      />
      <button className="intro-primary place-search-submit" type="submit" disabled={query.trim().length < 2 || status === 'loading'}>{status === 'loading' ? t('search.loading') : t('search.submit')}</button>
    </form>
    {/* Its own live region: the sheet itself must not re-announce its heading and
        field every time a result arrives. */}
    <p className="map-search-status" id={statusId} role="status" aria-live="polite">{message}</p>
    {results.length > 0 && <ul className="place-search-list" aria-label={t('search.results')}>
      {results.map((result) => <li key={`${result.lat},${result.lng},${result.name}`}>
        <button type="button" onClick={() => onSelect(result)}>
          <span>{result.name}</span>
          <small>{t('search.here')}</small>
        </button>
      </li>)}
    </ul>}
    <small>{t('search.note')}</small>
  </section>
}
