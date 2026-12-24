import type { ReactNode } from 'react'
import type { GithubAccount } from '../../../../shared/types'
import { StarText, type StarTextProps } from './StarText'

export interface SceneProps {
  accounts: GithubAccount[]
  onClose: () => void
}

// art lies inside the panel next to the text; children stand outside it.
interface SceneBodyProps extends StarTextProps {
  art?: ReactNode
  children?: ReactNode
}

export type SceneContent = Omit<SceneBodyProps, 'titleId' | 'laterRef'>

export function SceneBody({ art, children, ...text }: SceneBodyProps): React.JSX.Element {
  return (
    <>
      <div className="star-panel">
        {art}
        <StarText {...text} />
      </div>
      {children}
    </>
  )
}
