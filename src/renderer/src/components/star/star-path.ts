const INNER_RADIUS = 0.53

export function starPath(radius: number, cx = 0, cy = 0): string {
  const points = Array.from({ length: 10 }, (_, i) => {
    const angle = (Math.PI / 5) * i - Math.PI / 2
    const distance = i % 2 ? radius * INNER_RADIUS : radius
    const x = cx + distance * Math.cos(angle)
    const y = cy + distance * Math.sin(angle)
    return `${x.toFixed(3)} ${y.toFixed(3)}`
  })
  return `M${points.join('L')}Z`
}

export const STAR_VIEW_BOX = '-1.1 -1.1 2.2 2.2'
