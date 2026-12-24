/** One session of an agent whose CLI is about to be replaced. */
export interface UpdateRestartFacts {
  /**
   * `unreceived`: the prompt was sent, but the agent has not shown it got it. `cut`: the turn has
   * already ended because the update stopped it.
   */
  turn: 'none' | 'unreceived' | 'received' | 'cut'
  backgroundWork: boolean
  /** The turn writes a compaction or a handoff summary, whose waiter settles it as stopped. */
  summarising: boolean
  /** The turn waits for the answer to the one question it asked, shown in the chat. */
  questionOpen: boolean
  waitsOnOperator: boolean
  stoppedByOperator: boolean
  /** Archived, or continued in another session. */
  closed: boolean
}

/**
 * What a session does once the update settles: `rest` waits for its next prompt, `resend` sends the
 * prompt again, `await-answer` keeps the question open, `continue` carries on with the cut work.
 */
export type AfterUpdate = 'rest' | 'resend' | 'await-answer' | 'continue'

export function afterUpdate(facts: UpdateRestartFacts): AfterUpdate {
  if (facts.closed || facts.summarising || facts.stoppedByOperator) return 'rest'
  if (facts.turn === 'unreceived') return 'resend'
  if (facts.questionOpen) return 'await-answer'
  if (facts.waitsOnOperator) return 'rest'
  return facts.turn !== 'none' || facts.backgroundWork ? 'continue' : 'rest'
}
