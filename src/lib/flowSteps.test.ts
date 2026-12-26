import test from 'node:test'
import assert from 'node:assert/strict'
import { routeFlowSteps, roadPostFlowSteps, informationPostFlowSteps, rideReportFlowSteps } from './flowSteps.ts'
import type { FlowStep } from './types.ts'

// The rail is only readable if the states are mutually exclusive: exactly one
// step is current, and nothing is ever done after something still to do.
function assertOneCurrent(steps: FlowStep[]) {
  const states = steps.map((step) => step.state)
  const current = states.filter((state) => state === 'current').length
  const done = states.filter((state) => state === 'done').length
  // Either one step is current, or every step is done (a finished flow).
  assert.ok(current === 1 || (current === 0 && done === steps.length), `states: ${states.join(',')}`)
  const firstTodo = states.indexOf('todo')
  if (firstTodo !== -1) {
    assert.ok(!states.slice(firstTodo).includes('done'), `done after todo: ${states.join(',')}`)
  }
}

test('route rail walks start → goal → confirm', () => {
  assert.deepEqual(routeFlowSteps({ chosen: 0 }).map((s) => s.state), ['current', 'todo', 'todo'])
  assert.deepEqual(routeFlowSteps({ chosen: 1 }).map((s) => s.state), ['done', 'current', 'todo'])
  // A resolved second point still leaves the goal as the current step while the
  // router is working; otherwise neither step would be current.
  assert.deepEqual(routeFlowSteps({ chosen: 2, ready: false }).map((s) => s.state), ['done', 'current', 'todo'])
  assert.deepEqual(routeFlowSteps({ chosen: 2, ready: true }).map((s) => s.state), ['done', 'done', 'current'])
})

test('a finished route marks every step done instead of dropping the rail', () => {
  assert.deepEqual(routeFlowSteps({ chosen: 4, ready: true, complete: true }).map((s) => s.state), ['done', 'done', 'done'])
})

test('route steps are numbered and labelled', () => {
  const steps = routeFlowSteps({ chosen: 0 })
  assert.deepEqual(steps.map((s) => s.no), ['01', '02', '03'])
  // 仕上げ, not 確認: 確認 is the trust action (「今もこの情報どおり」) and the
  // same noun for "review your route" made the rail and the popup read alike.
  assert.deepEqual(steps.map((s) => s.label), ['出発地点', '目的地', '仕上げ'])
})

test('road posting is two steps and the form does not restart it', () => {
  assert.deepEqual(roadPostFlowSteps({ points: 0 }).map((s) => s.state), ['current', 'todo'])
  assert.deepEqual(roadPostFlowSteps({ points: 1 }).map((s) => s.state), ['current', 'todo'])
  // A second point that is still being routed is not a finished selection yet.
  assert.deepEqual(roadPostFlowSteps({ points: 2, ready: false }).map((s) => s.state), ['current', 'todo'])
  const ready = roadPostFlowSteps({ points: 2, ready: true })
  assert.deepEqual(ready.map((s) => s.state), ['done', 'current'])
  assert.deepEqual(ready.map((s) => s.label), ['区間を選ぶ', '書いて投稿'])
})

test('information posting follows the same two-step shape', () => {
  assert.deepEqual(informationPostFlowSteps({ placed: false }).map((s) => s.state), ['current', 'todo'])
  assert.deepEqual(informationPostFlowSteps({ placed: true }).map((s) => s.state), ['done', 'current'])
})

test('the after-ride candidate list is a two-step flow stuck on the first step', () => {
  const steps = rideReportFlowSteps()
  assert.deepEqual(steps.map((s) => s.state), ['current', 'todo'])
  assert.deepEqual(steps.map((s) => s.label), ['候補を選ぶ', '書いて投稿'])
  assertOneCurrent(steps)
})

test('every state combination holds the one-current rule', () => {
  for (const chosen of [0, 1, 2, 9]) {
    for (const ready of [false, true]) {
      for (const complete of [false, true]) {
        assertOneCurrent(routeFlowSteps({ chosen, ready, complete }))
        assertOneCurrent(roadPostFlowSteps({ points: chosen, ready }))
      }
    }
    assertOneCurrent(informationPostFlowSteps({ placed: chosen > 0 }))
  }
})
