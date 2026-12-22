import { describe, expect, it } from 'vitest'
import { planNudge, type NudgeInput } from '../../../src/main/work/nudge-policy'
import { MAX_NUDGES } from '../../../src/shared/work-step-state'
import type { WorkItem } from '../../../src/shared/types'

function item(patch: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 'W1',
    title: 'Add a dark theme',
    state: 'checking',
    steps: [
      { skill: 'review', status: 'passed', findings: 0 },
      { skill: 'audit', status: 'waiting', findings: 0 }
    ],
    fixes: 'none',
    counts: { found: 0, outside: 0, applied: 0, rejected: 0 },
    nudges: 0,
    ...patch
  }
}

const quiet: NudgeInput = {
  cleanEnd: true,
  askedUser: false,
  queued: false,
  waitingOnUser: false,
  continuing: false,
  checkedApart: new Set(),
  items: [item()]
}

describe('planNudge', () => {
  it('nudges a checking item with steps left, counting the nudge', () => {
    expect(planNudge(quiet)).toEqual({
      items: [item({ nudges: 1 })],
      text: 'Add a dark theme: steps left: audit.',
      stuck: false
    })
  })

  it('lists every item with steps left, including the fix step', () => {
    const fixes = item({
      id: 'W2',
      title: 'Second',
      steps: [{ skill: 'review', status: 'passed', findings: 1 }],
      fixes: 'waiting'
    })
    expect(planNudge({ ...quiet, items: [item(), fixes] })?.text).toBe(
      'Add a dark theme: steps left: audit.\nSecond: steps left: fixes.'
    )
  })

  it.each<[string, Partial<NudgeInput>]>([
    ['an error or cancelled turn', { cleanEnd: false }],
    ['a plain-text question to the user', { askedUser: true }],
    ['a queued prompt', { queued: true }],
    ['a question or permission waiting on the user', { waitingOnUser: true }],
    ['an account switch carrying the session on', { continuing: true }]
  ])('does not nudge after %s', (_, patch) => {
    expect(planNudge({ ...quiet, ...patch })).toBeNull()
  })

  it('does not nudge while every open item is being built, or when nothing is left', () => {
    expect(planNudge({ ...quiet, items: [item({ state: 'building' })] })).toBeNull()
    expect(planNudge({ ...quiet, items: [item({ state: 'done' })] })).toBeNull()
    expect(
      planNudge({
        ...quiet,
        items: [item({ steps: [{ skill: 'review', status: 'passed', findings: 0 }] })]
      })
    ).toBeNull()
  })

  it('nudges a checking item even while another one is being built', () => {
    const plan = planNudge({ ...quiet, items: [item({ id: 'W0', state: 'building' }), item()] })
    expect(plan?.text).toBe('Add a dark theme: steps left: audit.')
  })

  it('leaves an item be while checker sessions are on its checks, and nudges about the rest', () => {
    const apart = { ...quiet, checkedApart: new Set(['W1']) }
    expect(planNudge(apart)).toBeNull()
    const fixes = item({
      id: 'W2',
      title: 'Second',
      steps: [{ skill: 'review', status: 'passed', findings: 1 }],
      fixes: 'waiting'
    })
    expect(planNudge({ ...apart, items: [item({ id: 'W3' }), fixes] })?.text).toBe(
      'Add a dark theme: steps left: audit.\nSecond: steps left: fixes.'
    )
  })

  it('reminds about undecided remarks of an item whose other checks still run apart, while another item is decided', () => {
    const decided = item({
      id: 'W2',
      steps: [{ skill: 'review', status: 'passed', findings: 2 }],
      fixes: 'passed'
    })
    const held = item({
      steps: [
        { skill: 'review', status: 'passed', findings: 1 },
        { skill: 'audit', status: 'waiting', findings: 0 }
      ],
      fixes: 'waiting'
    })
    const plan = planNudge({ ...quiet, checkedApart: new Set(['W1']), items: [decided, held] })
    expect(plan?.text).toBe('Add a dark theme: steps left: fixes.')
    expect(plan?.items[1].nudges).toBe(1)
  })

  it(`stops after ${MAX_NUDGES} nudges without progress and marks the item stuck`, () => {
    let items = [item()]
    const texts: (string | null)[] = []
    const stuck: boolean[] = []
    for (let turn = 0; turn < MAX_NUDGES + 2; turn++) {
      const plan = planNudge({ ...quiet, items })
      texts.push(plan?.text ?? null)
      stuck.push(plan?.stuck ?? false)
      items = plan?.items ?? items
    }
    expect(texts.filter(Boolean)).toHaveLength(MAX_NUDGES)
    expect(texts.slice(MAX_NUDGES)).toEqual([null, null])
    expect(items[0]).toMatchObject({ state: 'stuck', nudges: MAX_NUDGES })
    expect(stuck).toEqual([false, false, false, true, false])
  })
})
