import type { SessionSkillFlow } from '../../shared/types'
import { TESTS_ONLY_STEP } from '../../shared/work-step'
import { tEnglish } from '../../renderer/src/strings/t'
import { shorten } from '../../shared/latest-sentence'
import { MAX_GOAL_CHARS } from '../../shared/orchestrator/goal-text'
import type { CheckerBrief } from './fresh-checks'

// opens: the session opens new work items; a flow turned off leaves only its open items' checks.
export function skillFlowRules(flow: SessionSkillFlow, opens: boolean): string[] {
  return [
    ...(opens ? [tEnglish('work.preamble.items')] : []),
    tEnglish('work.preamble.steps', {
      steps: [...flow.skills, tEnglish('skillFlows.fixesStep')].join(', ')
    }),
    tEnglish(flow.fresh ? 'work.preamble.apart' : 'work.preamble.checks'),
    tEnglish('work.preamble.fixes'),
    ...(opens && flow.fresh ? [tEnglish('work.preamble.recheck')] : [])
  ]
}

export function checkerRules({
  title,
  ticket,
  spec,
  item,
  skill,
  material,
  earlier
}: CheckerBrief): string[] {
  return [
    tEnglish('work.checker.rules.role'),
    tEnglish('work.checker.rules.noQuestions'),
    ...(ticket ? [tEnglish('work.checker.rules.ticket', { ticket })] : []),
    ...(spec
      ? [
          tEnglish('work.checker.rules.spec', {
            spec: JSON.stringify({ ...spec, goal: shorten(spec.goal, MAX_GOAL_CHARS) })
          })
        ]
      : [tEnglish('work.checker.rules.plainSpec')]),
    'document' in material
      ? tEnglish('work.checker.rules.document', { title, document: material.document })
      : 'merge' in material
        ? tEnglish('work.checker.rules.resolution', { title, ...material })
        : tEnglish('work.checker.rules.changes', { title, ...material }),
    ...(earlier
      ? [
          ...('merge' in material ? [] : [tEnglish('work.checker.rules.earlier')]),
          ...earlier.map(({ id, where, finding }) =>
            tEnglish('work.checker.remark', { id, where, finding })
          ),
          tEnglish('work.checker.rules.recheckReport', { item, skill })
        ]
      : [
          skill === TESTS_ONLY_STEP
            ? tEnglish('work.checker.rules.testsOnly')
            : tEnglish('work.checker.rules.skill', { skill }),
          tEnglish('work.checker.rules.report', { item, skill })
        ])
  ]
}
