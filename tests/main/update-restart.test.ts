import { expect, it } from 'vitest'
import {
  afterUpdate,
  type AfterUpdate,
  type UpdateRestartFacts
} from '../../src/main/agents/update-restart'

const idle: UpdateRestartFacts = {
  turn: 'none',
  backgroundWork: false,
  summarising: false,
  questionOpen: false,
  waitsOnOperator: false,
  stoppedByOperator: false,
  closed: false
}

it.each<[string, Partial<UpdateRestartFacts>, AfterUpdate]>([
  ['an idle session', {}, 'rest'],
  ['a working session', { turn: 'received' }, 'continue'],
  ['a turn the update already stopped', { turn: 'cut' }, 'continue'],
  ['such a turn the operator then stopped', { turn: 'cut', stoppedByOperator: true }, 'rest'],
  ['background work alone', { backgroundWork: true }, 'continue'],
  ['a prompt the agent has not shown it got', { turn: 'unreceived' }, 'resend'],
  ['an open question', { turn: 'received', questionOpen: true }, 'await-answer'],
  ['a session that waits on the operator', { turn: 'received', waitsOnOperator: true }, 'rest'],
  ['a new prompt after such a wait', { turn: 'unreceived', waitsOnOperator: true }, 'resend'],
  ['work the operator stopped', { backgroundWork: true, stoppedByOperator: true }, 'rest'],
  ['a compaction or handoff summary', { turn: 'received', summarising: true }, 'rest'],
  ['an archived or continued session', { backgroundWork: true, closed: true }, 'rest']
])('after an update, %s: %j → %s', (_, facts, expected) => {
  expect(afterUpdate({ ...idle, ...facts })).toBe(expected)
})
