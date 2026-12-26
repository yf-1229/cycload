// One vocabulary for "where am I in this task".
//
// Every task in the app is a short flow — posting a road (choose the stretch,
// then write it up), posting a place (choose the spot, then write it up),
// drawing a route (start, goal, confirm). Each flow shows the same rail, with
// the same numbered steps, so the position is learned once and read everywhere.
// The rail is also the app's *only* numbering: panel captions name a task
// ("投稿", "ルート") instead of counting panels, because a caption "02 — ルート"
// next to a step "01 出発地点" was two numbering systems on one card and the
// intro card's list, the route sheet and the road instructions each counted
// differently.
//
// Kept pure (and tested) rather than computed inline in the components: the
// rule that exactly one step is current — the thing that makes the rail
// readable at a glance — is easy to break in a JSX ternary and impossible to
// eyeball in every state combination.

import { ja } from './i18n.ts'
import type { FlowStep, TranslateFn } from './types.ts'

export const STEP_DONE = 'done'
export const STEP_CURRENT = 'current'
export const STEP_TODO = 'todo'

// `current` is the index of the step being worked on; passing the step count
// means the whole flow is done (the finished route keeps its rail, with every
// step marked done, so the end of the flow is still on screen).
function rail(labels: string[], current: number): FlowStep[] {
  return labels.map((label, index) => ({
    no: String(index + 1).padStart(2, '0'),
    label,
    state: index < current ? STEP_DONE : index === current ? STEP_CURRENT : STEP_TODO,
  }))
}

// A route needs two points before there is anything to confirm: the goal stays
// current until the line has been resolved, and only then does 確認 take over.
// Marking both done while the router was still working left the rail with no
// current step at all, which is the one state a progress rail must not have.
export function routeFlowSteps({ chosen = 0, ready = false, complete = false }: { chosen?: number; ready?: boolean; complete?: boolean } = {}, t: TranslateFn = ja): FlowStep[] {
  const labels = [t('steps.route.start'), t('steps.route.end'), t('steps.route.confirm')]
  if (complete) return rail(labels, labels.length)
  return rail(labels, chosen >= 2 && ready ? 2 : chosen >= 1 ? 1 : 0)
}

// Posting is two steps, and writing the report is the second one rather than a
// third screen. The rail therefore does not move when the dialog opens: the
// sheet says 書いて投稿 before the form appears, and the form says the same
// thing, so the step does not look like it restarted.
export function roadPostFlowSteps({ points = 0, ready = false }: { points?: number; ready?: boolean } = {}, t: TranslateFn = ja): FlowStep[] {
  return rail([t('steps.road.stretch'), t('steps.road.write')], points >= 2 && ready ? 1 : 0)
}

export function informationPostFlowSteps({ placed = false }: { placed?: boolean } = {}, t: TranslateFn = ja): FlowStep[] {
  return rail([t('steps.info.place'), t('steps.info.write')], placed ? 1 : 0)
}

// The after-ride report flow: pick a candidate from the ride log, then write
// the report. Picking a candidate hands over to the road posting flow, whose
// rail takes over from there — this rail only covers the candidate list.
export function rideReportFlowSteps(t = ja) {
  return rail([t('steps.ride.pick'), t('steps.ride.write')], 0)
}
