import { STEP_CURRENT, STEP_DONE } from '../lib/flowSteps.ts'
import type { FlowStep } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'

interface FlowStepsProps {
  steps: FlowStep[]
  label?: string
}

// The step rail shared by every task: the route sheet, the posting sheet, and
// the report form. `01 / 02 / 03` here is the app's only numbering — panel
// captions label a task without a number (see flowSteps.js for why).
//
// The completed/current state is duplicated into visually-hidden text because
// the pill styling is the only other signal, and a rail that reads as three
// equal words to a screen reader says nothing about where the user is.
export default function FlowSteps({ steps, label }: FlowStepsProps) {
  const { t } = useI18n()
  return <ol className="flow-steps" aria-label={label ?? t('steps.defaultLabel')}>
    {steps.map((step) => <li key={step.no} data-state={step.state}>
      <span className="step-no">{step.no}</span>
      {step.label}
      <span className="bh-sr-only">{step.state === STEP_CURRENT ? t('steps.current') : step.state === STEP_DONE ? t('steps.done') : ''}</span>
    </li>)}
  </ol>
}
