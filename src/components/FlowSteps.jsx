import { STEP_CURRENT, STEP_DONE } from '../lib/flowSteps.js'

// The step rail shared by every task: the route sheet, the posting sheet, and
// the report form. `01 / 02 / 03` here is the app's only numbering — panel
// captions label a task without a number (see flowSteps.js for why).
//
// The completed/current state is duplicated into visually-hidden text because
// the pill styling is the only other signal, and a rail that reads as three
// equal words to a screen reader says nothing about where the user is.
export default function FlowSteps({ steps, label = 'この作業の手順' }) {
  return <ol className="flow-steps" aria-label={label}>
    {steps.map((step) => <li key={step.no} data-state={step.state}>
      <span className="step-no">{step.no}</span>
      {step.label}
      <span className="bh-sr-only">{step.state === STEP_CURRENT ? '（現在の手順）' : step.state === STEP_DONE ? '（完了）' : ''}</span>
    </li>)}
  </ol>
}
