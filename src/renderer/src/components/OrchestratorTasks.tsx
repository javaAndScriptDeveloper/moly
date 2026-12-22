import { ChevronRight, Rocket } from 'lucide-react'
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { dayOf } from '../../../shared/day'
import type {
  OrchestratorGoal,
  OrchestratorState,
  OrchestratorTask
} from '../../../shared/orchestrator/state'
import { FORGOTTEN_AFTER_DAYS, forgottenAside } from '../../../shared/orchestrator/put-aside'
import { taskSpend } from '../../../shared/orchestrator/spend'
import { taskLanding } from '../../../shared/orchestrator/landing'
import type { AppState } from '../../../shared/types'
import { isWebUrl } from '../../../shared/web-url'
import { errorMessage, usdLabel } from '../format'
import { agentSessionIds } from '../fast-mode-view'
import { useAccept, useFlowEvidence, useNow, useWorkChecks } from '../hooks'
import { useSkillFlows } from './skills/hooks'
import {
  offersTestsGoal,
  REACHED_CHECKING,
  stuckAutoTryLines,
  stuckText,
  taskRounds,
  testsGoalText
} from '../orchestrator-checks'
import { PLAN_WORDS, goalHeadline, taskWord } from '../orchestrator-rows'
import { droppedWords } from '../../../shared/orchestrator/goal-text'
import { autopilotSummary } from '../orchestrator-settings-view'
import {
  RECENT_HOURS,
  asideLine,
  doneLine,
  goalFoldsIntoTask,
  goalProgress,
  heldProgress,
  needLine,
  panelSections,
  taskAgent,
  taskKey,
  taskSteps,
  testsRanText,
  timerDecisionLine,
  waitsFor,
  workLine,
  type GoalBar,
  type GoalGroup
} from '../orchestrator-task-view'
import type { HeldGoal } from '../../../shared/orchestrator/hold'
import { worktreePull } from '../../../shared/pull-requests'
import { run, select, selectTask, useMoly, type OrchestratorPanelState } from '../store'
import { plural, t } from '../strings/t'
import { FilesInTheWayChoice } from './AcceptInTheWay'
import { AgentLogo } from './AgentLogo'
import { AskActions, AskBody, AskPlace, type CardPlace } from './AskParts'
import { FastTaskMark } from './FastMode'
import { GoalActions } from './OrchestratorGoalActions'
import {
  ConfirmAsk,
  Fold,
  GoalBars,
  RowHead,
  RowLine,
  Section,
  UrgentDot
} from './OrchestratorPanelRows'
import { AllTestsRow } from './OrchestratorAllTests'
import { CheckRounds } from './OrchestratorCheckRounds'
import { LessonCards } from './OrchestratorLessons'
import { OrchestratorGoalView } from './OrchestratorGoalView'
import { GoalPlan } from './OrchestratorPlans'
import { StatusGlyph } from './StatusGlyph'
import { useWorkDestination } from './work-destination'

interface RowExtras {
  actions?: ReactNode
  asksAccept?: boolean
  showTaskKey?: boolean
  summary?: ReactNode
}

// Only live work: what needs the author, then what is at work; what landed lately and what was put
// aside fold away. A task opens in place.
export function OrchestratorTasks({
  state,
  orchestrator,
  shown,
  openTaskId,
  onToggleTask,
  onTalk,
  onSettings
}: {
  state: AppState
  orchestrator: OrchestratorState
  shown: OrchestratorPanelState['shown']
  openTaskId: string | null
  onToggleTask: (taskId: string) => void
  onTalk: () => void
  onSettings: () => void
}): React.JSX.Element {
  const { projectId } = orchestrator
  const now = useNow()
  const { needsYou, working, done, putAside, onHold, dropped } = panelSections(orchestrator, now)
  const forgotten = forgottenAside(orchestrator, now)
  const destination = useWorkDestination(projectId)
  const flows = useSkillFlows()
  const github = destination.value && destination.value.kind === 'github'
  const offerTests = offersTestsGoal(orchestrator)
  const [openGoalId, setOpenGoalId] = useState<string | null>(null)
  const [seenShown, setSeenShown] = useState(shown)
  if (seenShown !== shown) {
    setSeenShown(shown)
    setOpenGoalId(null)
  }
  const openGoal = orchestrator.goals.find(({ id }) => id === openGoalId)
  if (openGoalId !== null && !openGoal) setOpenGoalId(null)
  const row = (
    task: OrchestratorTask,
    line: ReactNode,
    { actions = null, asksAccept = false, showTaskKey = true, summary }: RowExtras = {}
  ): React.JSX.Element => (
    <TaskRow
      key={task.id}
      state={state}
      orchestrator={orchestrator}
      task={task}
      line={line}
      summary={summary}
      taskKey={showTaskKey ? taskKey(orchestrator, task) : null}
      asksAccept={asksAccept}
      actions={actions}
      shown={task.id === shown?.taskId}
      open={task.id === openTaskId}
      onToggle={() => onToggleTask(task.id)}
      offerTests={offerTests}
      github={github}
    />
  )
  const asideActions = (task: OrchestratorTask, moly = false): React.JSX.Element => (
    <span className="relative flex flex-wrap gap-1.5">
      <button
        type="button"
        className="btn btn-ghost h-[22px] px-2"
        onClick={() => run(window.moly.resumeOrchestratorTask(projectId, task.id))}
      >
        {t(moly ? 'orchestrator.aside.retry' : 'orchestrator.aside.resume')}
      </button>
      {moly && (
        <button
          type="button"
          className="btn h-[22px] px-2"
          onClick={() => {
            if (task.molyTaskId !== null) selectTask(task.molyTaskId)
            else if (openTaskId !== task.id) onToggleTask(task.id)
          }}
        >
          {t('orchestrator.aside.show')}
        </button>
      )}
      <button
        type="button"
        className="btn h-[22px] px-2"
        onClick={() => run(window.moly.deleteOrchestratorTask(projectId, task.id))}
      >
        {t('orchestrator.aside.delete')}
      </button>
    </span>
  )
  const goalRows = <Item,>(
    groups: GoalGroup<Item>[],
    rowOf: (item: Item, summary?: ReactNode, goalActions?: ReactNode) => React.JSX.Element
  ): React.JSX.Element[] =>
    groups.map(({ goal, lead, items }, index) =>
      goal && goalFoldsIntoTask(orchestrator, goal) ? (
        <Fragment key={goal.id}>
          {rowOf(
            items[0],
            <ProgressLine goal={goal} {...goalProgress(orchestrator, goal.id, lead)} />,
            <GoalActions projectId={projectId} goal={goal} />
          )}
        </Fragment>
      ) : goal ? (
        <GoalRow
          key={goal.id}
          orchestrator={orchestrator}
          goal={goal}
          lead={lead}
          onOpen={() => setOpenGoalId(goal.id)}
        >
          {items.map((item) => rowOf(item))}
        </GoalRow>
      ) : (
        <Fragment key={`goal-gone-${index}`}>{items.map((item) => rowOf(item))}</Fragment>
      )
    )
  const plan = (goal: OrchestratorGoal): React.JSX.Element => (
    <PlanRow key={goal.id} state={state} orchestrator={orchestrator} goal={goal} onTalk={onTalk} />
  )
  const needCount = needsYou.plans.length + needsYou.goals.flatMap(({ items }) => items).length
  const workCount = working.plans.length + working.goals.flatMap(({ items }) => items).length
  return (
    <>
      {destination.error && (
        <p role="alert" className="pb-1 text-xs text-st-error">
          {destination.error}
        </p>
      )}
      {openGoal ? (
        <OrchestratorGoalView
          orchestrator={orchestrator}
          goal={openGoal}
          onBack={() => setOpenGoalId(null)}
        />
      ) : (
        <>
          <button
            type="button"
            className="mb-1 flex w-full items-center gap-2 rounded-md bg-bg-well px-2.5 py-[7px] text-left text-xs text-fg-2 hover:bg-fill-2"
            onClick={onSettings}
          >
            <Rocket className="lucide size-3.5 shrink-0 text-muted" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words text-balance">
              {autopilotSummary(orchestrator.settings, flows.value)}
            </span>
            <ChevronRight className="lucide size-3.5 shrink-0 text-muted" aria-hidden="true" />
          </button>
          {flows.error && (
            <p role="alert" className="mb-1 px-2.5 text-xs text-st-error">
              {flows.error}
            </p>
          )}
          <AllTestsRow orchestrator={orchestrator} />
          <LessonCards orchestrator={orchestrator} />
          {needCount + workCount === 0 && (
            <p className="px-2.5 pt-5 pb-4 text-center text-xs text-muted">
              <b className="mb-0.5 block font-medium text-fg-2">
                {t('orchestrator.nothing.title')}
              </b>
              {t('orchestrator.nothing.how')}
            </p>
          )}
          {needCount > 0 && (
            <Section title={t('orchestrator.section.needsYou')} count={needCount}>
              {needsYou.plans.map(plan)}
              {goalRows(needsYou.goals, ({ task, ask }, summary, goalActions) =>
                ask.kind === 'stuck' ? (
                  <li key={task.id} aria-label={task.title} data-orchestrator-task={task.id}>
                    <StuckCard
                      state={state}
                      projectId={projectId}
                      task={task}
                      summary={summary}
                      goalActions={goalActions}
                    />
                  </li>
                ) : (
                  row(task, <span title={needLine(ask)}>{needLine(ask)}</span>, {
                    actions: (
                      <>
                        {ask.kind === 'put-aside' ? (
                          asideActions(task, true)
                        ) : ask.kind === 'no-change' ? (
                          <NoChangeActions projectId={projectId} taskId={task.id} />
                        ) : (
                          ask.kind !== 'accept' && (
                            <button
                              type="button"
                              className="btn relative h-[22px] px-2"
                              onClick={onTalk}
                            >
                              {t(
                                ask.kind === 'answer'
                                  ? 'orchestrator.now.answer'
                                  : 'orchestrator.now.decide'
                              )}
                            </button>
                          )
                        )}
                        {goalActions}
                      </>
                    ),
                    summary,
                    asksAccept: ask.kind === 'accept',
                    showTaskKey: false
                  })
                )
              )}
            </Section>
          )}
          {workCount > 0 && (
            <Section title={t('orchestrator.section.working')} count={workCount}>
              {working.plans.map(plan)}
              {goalRows(working.goals, (task, summary, goalActions) =>
                row(task, workLine(task, orchestrator), {
                  showTaskKey: false,
                  summary,
                  actions: goalActions
                })
              )}
            </Section>
          )}
          {onHold.length > 0 && (
            <Section
              title={t('orchestrator.section.onHold')}
              count={onHold.length}
              aside={
                onHold.length > 1 && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => run(window.moly.resumeAllOrchestratorGoals(projectId))}
                  >
                    {t('orchestrator.hold.resumeAll')}
                  </button>
                )
              }
            >
              {onHold.map((goal) => (
                <HeldGoalRow
                  key={goal.id}
                  orchestrator={orchestrator}
                  goal={goal}
                  now={now}
                  onOpen={() => setOpenGoalId(goal.id)}
                />
              ))}
            </Section>
          )}
          <div className="pt-2 pb-5">
            {done.length > 0 && (
              <Fold
                title={t('orchestrator.section.done')}
                count={done.length}
                aside={
                  <span className="text-muted">
                    {t('orchestrator.section.doneNote', { hours: RECENT_HOURS })}
                  </span>
                }
              >
                {done.map(({ task, mergedAt }) => {
                  const { by, when } = doneLine(task, mergedAt, now)
                  return row(
                    task,
                    <>
                      <span>{by}</span>
                      <span className="sep">{'·'}</span>
                      {when}
                    </>
                  )
                })}
              </Fold>
            )}
            {dropped.length > 0 && (
              <Fold title={t('orchestrator.section.dropped')} count={dropped.length} aside={null}>
                {dropped.map((goal) => (
                  <DroppedRow key={goal.id} goal={goal} />
                ))}
              </Fold>
            )}
            {forgotten.length > 0 && <AsideReminder projectId={projectId} tasks={forgotten} />}
            {putAside.length > 0 && (
              <Fold
                title={t('orchestrator.section.putAside')}
                count={putAside.length}
                badge
                note={t('orchestrator.section.putAsideNote')}
                aside={
                  <DeleteWithAsk
                    label={t('orchestrator.section.clearAll')}
                    count={putAside.length}
                    onDelete={() => run(window.moly.clearOrchestratorPutAside(projectId))}
                  />
                }
              >
                {putAside.map((task) =>
                  row(task, asideLine(task, now), {
                    actions: asideActions(task)
                  })
                )}
              </Fold>
            )}
          </div>
        </>
      )}
    </>
  )
}

// A goal by its plain sentence, with its key, urgency, tasks as bars and where it is now; its tasks
// in this section under it. A goal with tasks in two sections has a row in each.
function GoalRow({
  orchestrator,
  goal,
  lead,
  onOpen,
  children
}: {
  orchestrator: OrchestratorState
  goal: OrchestratorGoal
  lead: OrchestratorTask
  onOpen: () => void
  children: ReactNode
}): React.JSX.Element {
  const { headline } = goalHeadline(goal)
  return (
    <li aria-label={headline} className="border-t border-line pb-1 first:border-t-0">
      <RowHead
        glyph={taskWord(lead, orchestrator)[1]}
        title={
          <button
            type="button"
            className="min-w-0 text-left break-words after:absolute after:inset-0 after:content-['']"
            onClick={onOpen}
          >
            {headline}
          </button>
        }
        actions={<GoalActions projectId={orchestrator.projectId} goal={goal} />}
      >
        <ProgressLine goal={goal} {...goalProgress(orchestrator, goal.id, lead)} />
      </RowHead>
      <ul className="grid gap-0.5 pl-6">{children}</ul>
    </li>
  )
}

// A held goal reads as held by its two-bar glyph, not its colour; its tasks stay folded in it.
function HeldGoalRow({
  orchestrator,
  goal,
  now,
  onOpen
}: {
  orchestrator: OrchestratorState
  goal: HeldGoal
  now: Date
  onOpen: () => void
}): React.JSX.Element {
  const { headline } = goalHeadline(goal)
  return (
    <li aria-label={headline} className="border-t border-line first:border-t-0">
      <RowHead
        glyph="paused"
        title={
          <button
            type="button"
            className="min-w-0 text-left break-words after:absolute after:inset-0 after:content-['']"
            onClick={onOpen}
          >
            {headline}
          </button>
        }
        actions={
          <button
            type="button"
            className="btn btn-ghost relative h-[22px] px-2"
            aria-label={t('orchestrator.hold.resumeGoal', { title: headline })}
            onClick={() => run(window.moly.resumeOrchestratorGoal(orchestrator.projectId, goal.id))}
          >
            {t('orchestrator.hold.resume')}
          </button>
        }
      >
        <ProgressLine goal={goal} {...heldProgress(orchestrator, goal, now)} />
      </RowHead>
    </li>
  )
}

function ProgressLine({
  goal,
  bars,
  where
}: {
  goal: OrchestratorGoal
  bars: GoalBar[]
  where: string
}): React.JSX.Element {
  const { key } = goalHeadline(goal)
  return (
    <p className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted">
      {goal.urgent && <UrgentDot />}
      {key && <span className="num text-[11px] text-faint">{key}</span>}
      <GoalBars bars={bars} />
      <span className="truncate tabular-nums">{where}</span>
    </p>
  )
}

function DroppedRow({ goal }: { goal: OrchestratorGoal }): React.JSX.Element | null {
  if (!goal.dropped) return null
  const { key, headline: title } = goalHeadline(goal)
  return (
    <li aria-label={title} className="-mx-1.5 px-1.5">
      <RowHead glyph="idle" title={<span className="truncate font-medium">{title}</span>}>
        <RowLine taskKey={key}>{droppedWords(goal.dropped)}</RowLine>
      </RowHead>
    </li>
  )
}

// Tasks put aside for over two days: delete them, or keep them until newer ones are that old.
function AsideReminder({
  projectId,
  tasks
}: {
  projectId: string
  tasks: OrchestratorTask[]
}): React.JSX.Element {
  const count = tasks.length
  return (
    <p className="flex items-center gap-2 border-t border-line px-1 py-1.5 text-xs text-muted">
      <span className="min-w-0 truncate">
        {plural('orchestrator.aside.reminder', count, { days: FORGOTTEN_AFTER_DAYS })}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        <DeleteWithAsk
          label={plural('orchestrator.aside.deleteThese', count)}
          count={count}
          onDelete={() =>
            run(
              window.moly.deleteOrchestratorForgottenAside(
                projectId,
                tasks.map(({ id }) => id)
              )
            )
          }
        />
        <button
          type="button"
          className="link"
          onClick={() => run(window.moly.keepOrchestratorAside(projectId))}
        >
          {plural('orchestrator.aside.keepThem', count)}
        </button>
      </span>
    </p>
  )
}

// Deletes put-aside tasks with their worktrees, so it asks once more first.
function DeleteWithAsk({
  label,
  count,
  onDelete
}: {
  label: string
  count: number
  onDelete: () => void
}): React.JSX.Element {
  const [confirming, setConfirming] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const kept = useRef(false)
  useEffect(() => {
    if (confirming || !kept.current) return
    kept.current = false
    trigger.current?.focus()
  }, [confirming])
  if (!confirming)
    return (
      <button ref={trigger} type="button" className="link" onClick={() => setConfirming(true)}>
        {label}
      </button>
    )
  return (
    <ConfirmAsk
      ask={t('orchestrator.section.clearAsk', { count })}
      confirm={t('orchestrator.aside.delete')}
      onConfirm={() => {
        setConfirming(false)
        onDelete()
      }}
      onKeep={() => {
        kept.current = true
        setConfirming(false)
      }}
    />
  )
}

// A goal still on its way to tasks: being planned or checked, waiting for Approve, or failed.
function PlanRow({
  state,
  orchestrator,
  goal,
  onTalk
}: {
  state: AppState
  orchestrator: OrchestratorState
  goal: OrchestratorGoal
  onTalk: () => void
}): React.JSX.Element | null {
  const { plan } = goal
  if (plan.state === 'planned') return null
  const { key, headline: title } = goalHeadline(goal)
  const [word, glyph] = PLAN_WORDS[plan.state]
  return (
    <li aria-label={title} className="-mx-1.5 grid gap-1.5 px-1.5 pb-1.5">
      <RowHead
        glyph={glyph}
        title={<span className="truncate font-medium">{title}</span>}
        actions={
          plan.state !== 'failed' && <GoalActions projectId={orchestrator.projectId} goal={goal} />
        }
      >
        <RowLine taskKey={key}>{t(`orchestrator.word.${word}`)}</RowLine>
      </RowHead>
      {plan.state !== 'planning' && (
        <GoalPlan
          state={state}
          projectId={orchestrator.projectId}
          orchestrator={orchestrator}
          goal={goal}
          onTalk={onTalk}
        />
      )}
    </li>
  )
}

function TaskRow({
  state,
  orchestrator,
  task,
  line,
  taskKey,
  summary,
  asksAccept,
  actions,
  shown,
  open,
  onToggle,
  offerTests,
  github
}: {
  state: AppState
  orchestrator: OrchestratorState
  task: OrchestratorTask
  line: ReactNode
  taskKey: string | null
  summary?: ReactNode
  asksAccept: boolean
  actions: ReactNode
  shown: boolean
  open: boolean
  onToggle: () => void
  offerTests: boolean
  github: boolean | null
}): React.JSX.Element {
  const { projectId } = orchestrator
  const acceptance = useAccept(projectId, task.id)
  const detailId = useId()
  const builderId = state.tasks.find(({ id }) => id === task.molyTaskId)?.builderSessionId
  const timerDecision = timerDecisionLine(orchestrator, task.id)
  const { tryAt } = task
  // A builder's own saved page wins; a fresh builder opens the project's address.
  const tryIt = (sessionId: string, address: string): Promise<unknown> => {
    const saved = state.sessions.find(({ id }) => id === sessionId)?.preview?.url
    return saved && isWebUrl(saved)
      ? window.moly.openPreview(sessionId)
      : window.moly.navigatePreview(sessionId, address)
  }
  const spent = taskSpend(task, state.sessions, dayOf(new Date())).total
  const costShown = orchestrator.settings.showCost && spent > 0
  const agents = agentSessionIds(state.sessions, task)
  return (
    <li
      aria-label={task.title}
      aria-current={shown || undefined}
      data-orchestrator-task={task.id}
      className={`-mx-1.5 rounded-md px-1.5 ${open ? 'bg-fill' : 'hover:bg-fill'}`}
    >
      <RowHead
        glyph={taskWord(task, orchestrator)[1]}
        title={
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            title={task.title}
            className="min-w-0 truncate text-left font-medium after:absolute after:inset-0 after:content-['']"
            onClick={onToggle}
          >
            {task.title}
          </button>
        }
        actions={
          (agents.length > 0 || costShown || actions || asksAccept) && (
            <>
              {agents.length > 0 && (
                <FastTaskMark
                  sessionIds={agents}
                  settingOn={orchestrator.settings.fastMode !== null}
                />
              )}
              {costShown && <span className="num text-xs text-muted">{usdLabel(spent)}</span>}
              {actions}
              {asksAccept && (
                <span className="flex gap-1.5">
                  {builderId && tryAt && (
                    <button
                      type="button"
                      className="btn relative h-[22px] px-2"
                      title={t('orchestrator.tryItTitle')}
                      onClick={() => {
                        select(builderId)
                        run(tryIt(builderId, tryAt), builderId)
                      }}
                    >
                      {t('orchestrator.tryIt')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary relative h-[22px] px-2"
                    title={
                      github === null
                        ? undefined
                        : t(
                            `orchestrator.acceptTitle.${taskLanding({ github, sendEachTask: orchestrator.settings.sendEachTask }, task)}`
                          )
                    }
                    disabled={acceptance.accepting}
                    onClick={() => acceptance.accept()}
                  >
                    {acceptance.accepting ? t('orchestrator.accepting') : t('orchestrator.accept')}
                  </button>
                </span>
              )}
            </>
          )
        }
      >
        {summary}
        <RowLine taskKey={taskKey}>{line}</RowLine>
        {timerDecision && <RowLine taskKey={null}>{timerDecision}</RowLine>}
      </RowHead>
      {task.step === 'ready' && task.untested && (
        <div className="flex min-w-0 flex-wrap items-center pb-1 pl-6 text-xs text-muted">
          <span>{t('orchestrator.noTests.line')}</span>
          {offerTests && (
            <>
              <span className="sep">{'·'}</span>
              <button
                type="button"
                className="link"
                onClick={() => run(window.moly.addOrchestratorGoal(projectId, testsGoalText()))}
              >
                {t('orchestrator.noTests.offer')}
              </button>
            </>
          )}
        </div>
      )}
      <FilesInTheWayChoice acceptance={acceptance} className="pb-1.5 pl-6 text-xs" />
      {acceptance.failure && (
        <p role="alert" className="pb-1 pl-6 text-xs text-st-error">
          {acceptance.failure}
        </p>
      )}
      {open && (
        <TaskDetail
          id={detailId}
          state={state}
          orchestrator={orchestrator}
          task={task}
          github={github}
        />
      )}
    </li>
  )
}

function TaskDetail({
  id,
  state,
  orchestrator,
  task,
  github
}: {
  id: string
  state: AppState
  orchestrator: OrchestratorState
  task: OrchestratorTask
  github: boolean | null
}): React.JSX.Element {
  const [technical, setTechnical] = useState(false)
  const [checksOpen, setChecksOpen] = useState(true)
  const checksId = useId()
  const pulls = useMoly((store) => store.pullRequests)
  const liveTests = useMoly((store) => store.testProgress.tasks[task.id])
  const molyTask = state.tasks.find(({ id: taskId }) => taskId === task.molyTaskId)
  const builder = state.sessions.find(
    ({ id: sessionId }) => sessionId === molyTask?.builderSessionId
  )
  const { checks: reported, failure } = useWorkChecks(builder?.id, builder?.work)
  const evidence = useFlowEvidence(builder)
  const shown = taskAgent(task, molyTask?.builderSessionId, builder)
  const rounds = REACHED_CHECKING.includes(task.step)
    ? taskRounds(task, builder?.work, evidence, reported, liveTests)
    : []
  const pull = molyTask ? worktreePull(pulls, orchestrator.projectId, molyTask.branch) : null
  const pullNumber = pull?.kind === 'open' ? pull.pull.number : task.pull?.number
  // A merged task's worktree is gone; only a merge on this Mac kept its branch.
  const branch = molyTask?.branch ?? task.merge?.branch
  return (
    <div id={id} className="grid gap-3 pt-1 pb-3 pl-6 text-xs leading-[18px]">
      <div>
        <h4 className="mb-1 text-[11px] font-semibold text-muted">{t('orchestrator.task.see')}</h4>
        <p className="break-words text-fg-2">{task.outcome}</p>
      </div>
      <div>
        <h4 className="mb-1 text-[11px] font-semibold text-muted">
          {t('orchestrator.task.steps')}
        </h4>
        <ul aria-label={t('orchestrator.task.steps')} className="grid gap-0.5">
          {taskSteps(task, orchestrator).map((line) => {
            const foldable = line.step === 'checking' && rounds.length > 0
            return (
              <li
                key={line.step}
                className="grid grid-cols-[14px_112px_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5"
              >
                <StatusGlyph state={line.glyph} />
                {foldable ? (
                  <button
                    type="button"
                    aria-expanded={checksOpen}
                    aria-controls={checksId}
                    className="flex items-center gap-1 text-left text-fg-2"
                    onClick={() => setChecksOpen(!checksOpen)}
                  >
                    {line.name}
                    <ChevronRight
                      className={`lucide size-3.5 shrink-0 text-muted ${checksOpen ? 'rotate-90' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                ) : (
                  <span className="text-fg-2">{line.name}</span>
                )}
                <span className="break-words text-muted">{line.text}</span>
                {foldable && (
                  // A new builder starts its rounds over, so the author's choices start over too.
                  <CheckRounds
                    key={builder?.id}
                    id={checksId}
                    title={task.title}
                    rounds={rounds}
                    hidden={!checksOpen}
                  />
                )}
              </li>
            )
          })}
        </ul>
        {failure && (
          <p role="alert" className="mt-1 text-st-error">
            {failure}
          </p>
        )}
      </div>
      <dl className="grid grid-cols-[80px_minmax(0,1fr)] gap-x-2 gap-y-1 text-fg-2">
        <dt className="text-muted">{t('orchestrator.task.complexity')}</dt>
        <dd>{t('orchestrator.task.complexityValue', { complexity: task.complexity })}</dd>
        <dt className="text-muted">{t('orchestrator.task.agent')}</dt>
        <dd className="flex items-center gap-1.5">
          <AgentLogo agent={shown.agent} decorative />
          {shown.label}
          {!shown.started && (
            <span className="text-muted">
              <span className="sep">{'·'}</span>
              {t('orchestrator.task.agentNotStarted')}
            </span>
          )}
        </dd>
        <dt className="text-muted">{t('orchestrator.task.waitsFor')}</dt>
        <dd className="break-words">{waitsFor(task, orchestrator, github)}</dd>
        {task.tests && (
          <>
            <dt className="text-muted">{t('orchestrator.task.tests')}</dt>
            <dd className="break-words">{testsRanText(task.tests)}</dd>
          </>
        )}
        {technical && (
          <>
            {(branch !== undefined || task.step !== 'merged') && (
              <>
                <dt className="text-muted">{t('orchestrator.task.branch')}</dt>
                <dd className={branch === undefined ? undefined : 'num break-all'}>
                  {branch ?? t('orchestrator.task.notStarted')}
                </dd>
              </>
            )}
            {(pullNumber !== undefined || task.step !== 'merged') && (
              <>
                <dt className="text-muted">{t('orchestrator.task.pullRequest')}</dt>
                <dd className="break-words">
                  {pullNumber !== undefined ? (
                    <span className="num">{t('pullRequests.number', { number: pullNumber })}</span>
                  ) : (
                    t('orchestrator.task.noPullRequest')
                  )}
                </dd>
              </>
            )}
            <dt className="text-muted">{t('orchestrator.task.approach')}</dt>
            <dd className="break-words">{task.approach}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap gap-1.5">
        {builder && (
          <button type="button" className="btn" onClick={() => select(builder.id)}>
            {t('orchestrator.task.openChat')}
          </button>
        )}
        {task.step !== 'merged' && task.status !== 'put-aside' && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              run(window.moly.orchestratorTaskPutAside(orchestrator.projectId, task.id))
            }
          >
            {t('orchestrator.task.putAside')}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost"
          aria-expanded={technical}
          onClick={() => setTechnical(!technical)}
        >
          {t(technical ? 'orchestrator.task.hideTechnical' : 'orchestrator.task.technical')}
        </button>
      </div>
    </div>
  )
}

function NoChangeActions({
  projectId,
  taskId
}: {
  projectId: string
  taskId: string
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const act = (action: (projectId: string, taskId: string) => Promise<void>): void => {
    setBusy(true)
    run(action(projectId, taskId).finally(() => setBusy(false)))
  }
  return (
    <span className="flex gap-1.5">
      <button
        type="button"
        className="btn btn-primary relative h-[22px] px-2"
        disabled={busy}
        onClick={() => act(window.moly.closeUnchangedOrchestratorTask)}
      >
        {t('orchestrator.noChange.close')}
      </button>
      <button
        type="button"
        className="btn relative h-[22px] px-2"
        disabled={busy}
        onClick={() => act(window.moly.sendBackUnchangedOrchestratorTask)}
      >
        {t('orchestrator.noChange.sendBack')}
      </button>
    </span>
  )
}

export function StuckCard({
  state,
  projectId,
  task,
  place,
  summary,
  goalActions
}: {
  state: AppState
  projectId: string
  task: OrchestratorTask
  place?: CardPlace
  summary?: ReactNode
  goalActions?: ReactNode
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const now = useNow()
  const molyTask = state.tasks.find(({ id }) => id === task.molyTaskId)
  const act = (action: (projectId: string, taskId: string) => Promise<void>): void => {
    setBusy(true)
    setFailure(null)
    action(projectId, task.id)
      .catch((error: unknown) => setFailure(errorMessage(error)))
      .finally(() => setBusy(false))
  }
  return (
    <article className="ask" aria-label={t('orchestrator.stuck.label', { title: task.title })}>
      <div className="group flex min-w-0 items-center gap-2">
        <StatusGlyph state="error" />
        <b className="shrink-0 font-medium">{t('orchestrator.stuck.title')}</b>
        <AskPlace place={place} title={task.title} />
        {goalActions && <span className="ml-auto flex items-center gap-2">{goalActions}</span>}
      </div>
      {summary}
      <AskBody>
        <p className="max-w-[68ch] text-fg-2">{stuckText(task)}</p>
        {stuckAutoTryLines(task, now).map((line) => (
          <p key={line} className="mt-1 max-w-[68ch] text-xs text-muted">
            {line}
          </p>
        ))}
        <p className="mt-1 text-xs text-muted">{t('orchestrator.stuck.others')}</p>
      </AskBody>
      <AskActions>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => act(window.moly.retryOrchestratorTask)}
        >
          {t('orchestrator.stuck.retry')}
        </button>
        {molyTask && (
          <button type="button" className="btn" onClick={() => selectTask(molyTask.id)}>
            {t('orchestrator.stuck.show')}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => act(window.moly.orchestratorTaskPutAside)}
        >
          {t('orchestrator.stuck.putAside')}
        </button>
      </AskActions>
      {failure && (
        <p role="alert" className="mt-1.5 ml-[22px] text-xs text-st-error">
          {failure}
        </p>
      )}
    </article>
  )
}
