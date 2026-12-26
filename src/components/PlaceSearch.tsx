import { useId } from 'react'
import type { PlaceResult } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'
import PlaceSearchField from './PlaceSearchField.tsx'

interface PlaceSearchProps {
  onClose: () => void
  onSelect: (result: PlaceResult) => void
}

// Place search exists because the map cannot be navigated without a pointer and
// because coverage is sparse: "get me to my ward" is the first thing a rider
// needs, and panning there blind is not an answer. It is a sheet in the same
// corner as every other task, with one field, one result list and one exit.
// The field itself is the shared PlaceSearchField — the route planner's
// start/destination inputs (#64) use the same one, so the geocoder is only ever
// reached through searchPlaces. Choosing a result flies the map there (zoom 15,
// in App's goToPlace) and closes the sheet.
export default function PlaceSearch({ onClose, onSelect }: PlaceSearchProps) {
  const { t } = useI18n()
  const headingId = useId()

  return <section className="intro-card place-search" aria-labelledby={headingId}>
    <div className="intro-top">
      <p className="bh-caption">{t('search.caption')}</p>
      <div className="intro-top-actions">
        <button className="intro-close" onClick={onClose} aria-label={t('common.close')}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
      </div>
    </div>
    <h2 id={headingId}>{t('search.title')}</h2>
    <PlaceSearchField
      label={t('search.label')}
      placeholder={t('search.placeholder')}
      selectLabel={t('search.here')}
      resultsLabel={t('search.results')}
      autoFocus
      onSelect={onSelect}
    />
    <small>{t('search.note')}</small>
  </section>
}
