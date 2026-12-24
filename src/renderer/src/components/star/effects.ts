import { reducedMotion } from '../../dom'
import { STAR_VIEW_BOX, starPath } from './star-path'

const SVG = 'http://www.w3.org/2000/svg'
const LAYER = 'dialog, .star-card'
const nothing = (): void => {}

interface Spot {
  x: number
  y: number
  width: number
}

function centre(layer: Element, target: Element): Spot {
  const from = layer.getBoundingClientRect()
  const { left, top, width, height } = target.getBoundingClientRect()
  return { x: left + width / 2 - from.left, y: top + height / 2 - from.top, width }
}

// Sends one star over the layer and removes it at the end. Returns what stops it early; onEnd is
// then not called.
function launch(
  layer: Element,
  { x, y }: Pick<Spot, 'x' | 'y'>,
  size: number,
  keyframes: Keyframe[],
  timing: KeyframeAnimationOptions,
  onEnd: () => void
): () => void {
  const star = document.createElementNS(SVG, 'svg')
  star.setAttribute('class', 'star-piece')
  star.setAttribute('viewBox', STAR_VIEW_BOX)
  star.setAttribute('aria-hidden', 'true')
  Object.assign(star.style, {
    width: `${size}px`,
    height: `${size}px`,
    left: `${x - size / 2}px`,
    top: `${y - size / 2}px`
  })
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', starPath(1))
  star.append(path)
  layer.append(star)
  const animation = star.animate(keyframes, timing)
  animation.onfinish = () => {
    star.remove()
    onEnd()
  }
  return () => {
    animation.cancel()
    star.remove()
  }
}

// A star flies from one element to another in the same scene.
export function fly(
  from: Element,
  to: Element,
  duration: number,
  onLanded: () => void
): () => void {
  const layer = from.closest(LAYER)
  if (!layer || reducedMotion()) {
    onLanded()
    return nothing
  }
  const start = centre(layer, from)
  const end = centre(layer, to)
  const dx = end.x - start.x
  const dy = end.y - start.y
  return launch(
    layer,
    start,
    Math.max(34, Math.min(end.width, 62)),
    [
      { transform: 'scale(.4)' },
      {
        transform: `translate(${dx * 0.35 - 60}px,${dy * 0.6}px) rotate(200deg) scale(1.25)`,
        offset: 0.55
      },
      { transform: `translate(${dx}px,${dy}px) rotate(360deg) scale(1)` }
    ],
    { duration, easing: 'cubic-bezier(.4,0,.3,1)' },
    onLanded
  )
}

export function burst(from: Element, count: number): () => void {
  const layer = from.closest(LAYER)
  if (!layer || reducedMotion()) return nothing
  const start = centre(layer, from)
  const stops = Array.from({ length: count }, (_, i) => {
    const angle = (Math.PI * 2 * i) / count
    const distance = 80 + (i % 3) * 42
    const dx = Math.cos(angle) * distance
    const dy = Math.sin(angle) * distance
    return launch(
      layer,
      start,
      8 + (i % 4) * 5,
      [
        { transform: 'scale(.3)', opacity: 1 },
        {
          transform: `translate(${dx}px,${dy - 34}px) rotate(200deg) scale(1)`,
          opacity: 1,
          offset: 0.55
        },
        {
          transform: `translate(${dx * 1.15}px,${dy + 60}px) rotate(380deg) scale(.5)`,
          opacity: 0
        }
      ],
      { duration: 950 + (i % 5) * 90, easing: 'cubic-bezier(.15,.7,.5,1)' },
      nothing
    )
  })
  return () => stops.forEach((stop) => stop())
}

const TAIL = [40, 24, 18, 13, 9, 7]

// A star with a tail falls across the window, from its top left corner to the target.
export function fall(to: Element): () => void {
  const layer = to.closest(LAYER)
  if (!layer || reducedMotion()) return nothing
  const { left, top } = layer.getBoundingClientRect()
  const x = -60 - left
  const y = 40 - top
  const end = centre(layer, to)
  const dx = end.x - x
  const dy = end.y - y
  const path = `path('M ${x} ${y} C ${x + dx * 0.42} ${y - dy * 0.07} ${x + dx * 0.82} ${y + dy * 0.26} ${end.x} ${end.y}')`
  const flight = { offsetPath: path, offsetRotate: '0deg' }
  const stops = TAIL.map((size, i) =>
    launch(
      layer,
      { x: size / 2, y: size / 2 },
      size,
      [
        { ...flight, offsetDistance: '0%', transform: 'none', opacity: i === 0 ? 1 : 0.9 },
        {
          ...flight,
          offsetDistance: '100%',
          transform: 'rotate(1080deg)',
          opacity: i === 0 ? 1 : 0
        }
      ],
      { duration: 1050, delay: i * 55, easing: 'cubic-bezier(.45,.05,.75,.7)', fill: 'both' },
      nothing
    )
  )
  return () => stops.forEach((stop) => stop())
}
