import type { AppState } from '../../../shared/types'
import { boardContent, liveFilter } from '../board-menu'
import { useBoardModel, useBoardPulls } from '../hooks'
import { useMoly } from '../store'
import { BoardAccounts } from './BoardAccounts'
import { BoardIdle } from './BoardIdle'
import { BoardNow } from './BoardNow'
import { BoardStorage } from './BoardStorage'
import { PickBar } from './PickBar'

export function Board({ state }: { state: AppState }): React.JSX.Element {
  const view = useMoly((store) => store.boardView)
  const model = useBoardModel(
    state,
    useMoly((store) => store.lastLine)
  )
  const filter = liveFilter(view, state.spaces)
  const content = boardContent(model, filter)
  const pulls = useBoardPulls(state)
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        {view.page === 'accounts' ? (
          <BoardAccounts state={state} />
        ) : view.page === 'storage' ? (
          <BoardStorage />
        ) : view.page === 'idle' ? (
          <BoardIdle idle={content.idle} filtered={filter !== null} />
        ) : (
          <BoardNow
            state={state}
            content={content}
            pulls={{
              ...pulls,
              rows: pulls.rows.filter((row) => filter === null || row.space.id === filter)
            }}
            filter={filter}
          />
        )}
      </div>
      {view.page === 'now' && <PickBar state={state} content={content} />}
    </div>
  )
}
