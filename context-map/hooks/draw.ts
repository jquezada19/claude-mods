import type { GroupId, Sample, Snapshot } from '../types'

export const BAND_BAR_H = 8
export const PANE_BAR_H = 24
export const CHART_H = 56

const GAP = 2
const MIN_SEGMENT = 2
const HATCH = 'hatch'

/** One hue per group, checked for colour-blind separation in this order on both grounds. */
export const COLORS: Record<GroupId, { light: string; dark: string }> = {
  system: { light: '#ee7fac', dark: '#e24d8b' },
  tools: { light: '#f2a600', dark: '#d28e05' },
  memory: { light: '#00b894', dark: '#00a888' },
  skills: { light: '#f47230', dark: '#e76624' },
  other: { light: '#8f8e89', dark: '#8f8e89' },
  messages: { light: '#257de0', dark: '#338ced' },
}

const ids = Object.keys(COLORS) as GroupId[]
const fills = (mode: 'light' | 'dark'): string => ids.map(id => `.g-${id}{fill:${COLORS[id][mode]}}`).join('')

const CSS =
  `<style>${fills('light')}.free{fill:#e8e7e2}.hs{stroke:#85847e}.th{fill:#3d3d3a}.col{fill:#8f8e89}.now{fill:#3d3d3a}.base{fill:#d9d8d3}` +
  `@media (prefers-color-scheme: dark){${fills('dark')}.free{fill:#3a3a37}.hs{stroke:#989791}.th{fill:#e4e3de}.col{fill:#7d7d79}.now{fill:#e4e3de}.base{fill:#40403e}}</style>`

const px = (n: number): string => String(Math.round(n * 100) / 100)

export type Segment = { id: GroupId; x: number; w: number }

/** The used part's width is the true share of the window; minimum widths only move space inside it. */
export const segmentsOf = (s: Snapshot, width: number): Segment[] => {
  const shown = s.groups.filter(group => group.tokens > 0)
  const tokens = shown.reduce((total, group) => total + group.tokens, 0)

  if (tokens === 0 || s.window <= 0) {
    return []
  }

  const used = Math.min(1, s.total / s.window) * width
  const widths = shown.map(group => (group.tokens / tokens) * used)

  const spare = used - shown.length * MIN_SEGMENT

  if (spare >= 0) {
    // Every group gets the minimum; what is left is shared by how far each was above it.
    const above = widths.map(w => Math.max(0, w - MIN_SEGMENT))
    const aboveAll = above.reduce((total, w) => total + w, 0)
    above.forEach((w, i) => {
      widths[i] = MIN_SEGMENT + (aboveAll === 0 ? 0 : (w / aboveAll) * spare)
    })
  }

  let x = 0

  return shown.map((group, i) => {
    const w = widths[i] ?? 0
    const segment = { id: group.id, x, w }
    x += w

    return segment
  })
}

/** The window as one bar: what is used by group, what is free, and the compaction reserve hatched. */
export const barSvg = (s: Snapshot, width: number, height: number): string => {
  const radius = Math.min(4, height / 2)
  const segments = segmentsOf(s, width)
  const used = segments.reduce((total, segment) => total + segment.w, 0)
  const isOver = s.total > s.window
  const reserveX = isOver || s.window <= 0 ? width : Math.max(used, width - (s.buffer / s.window) * width)
  const body = segments
    .map((segment, i) => {
      // The gap comes out of the segment, so the next one still starts at its true place.
      const gap = i < segments.length - 1 && segment.w > GAP * 2 ? GAP : segment.w > 1 && i < segments.length - 1 ? 0.5 : 0

      return `<rect class="g-${segment.id}" x="${px(segment.x)}" y="0" width="${px(segment.w - gap)}" height="${height}"/>`
    })
    .join('')
  const reserve = reserveX < width ? `<rect x="${px(reserveX)}" y="0" width="${px(width - reserveX)}" height="${height}" fill="url(#${HATCH})"/>` : ''
  const lineX = s.threshold === null || isOver || s.window <= 0 ? null : Math.min(width - 1.5, (s.threshold / s.window) * width)
  const line = lineX === null ? '' : `<rect class="th" x="${px(lineX)}" y="0" width="1.5" height="${height}"/>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${CSS}` +
    `<defs><clipPath id="c"><rect width="${width}" height="${height}" rx="${radius}"/></clipPath>` +
    `<pattern id="${HATCH}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line class="hs" x1="0" y1="0" x2="0" y2="5" stroke-width="2.5"/></pattern></defs>` +
    `<g clip-path="url(#c)"><rect class="free" x="${px(used)}" y="0" width="${px(Math.max(0, width - used))}" height="${height}"/>${body}${reserve}${line}</g></svg>`
  )
}

/** The band title's colours, the same three usage-hp draws its hearts in. */
export const FILLS = { green: '#4fb36b', yellow: '#e0b93a', red: '#ef3b36' }
export const GAUGE = 14

/** The title's mark: a ring filled clockwise from the top by the share of the window in use. */
export const gaugeSvg = (share: number, fill: string): string => {
  const way = Math.max(0, Math.min(1, share))
  const angle = way * 2 * Math.PI
  const pie =
    way >= 0.995
      ? `<circle cx="8" cy="8" r="5" fill="${fill}"/>`
      : `<path d="M8 8V3A5 5 0 ${way > 0.5 ? 1 : 0} 1 ${px(8 + 5 * Math.sin(angle))} ${px(8 - 5 * Math.cos(angle))}Z" fill="${fill}"/>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${GAUGE}" height="${GAUGE}" viewBox="0 0 16 16">` +
    `<circle cx="8" cy="8" r="7" fill="none" stroke="${fill}" stroke-opacity="0.55" stroke-width="1.4"/>${pie}</svg>`
  )
}

/** The same mark as one character, to the nearest quarter; only an empty window is empty. */
export const gaugeChar = (share: number): string => (share <= 0 ? '○' : (['◔', '◑', '◕', '●'][Math.max(1, Math.min(4, Math.round(share * 4))) - 1] ?? '●'))

/** One group's colour mark beside its row. */
export const markSvg = (id: GroupId): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10">${CSS}<rect class="g-${id}" width="10" height="10" rx="3"/></svg>`

/** The fill at each turn's end, the newest darkest, against the line where the window ends in practice. */
export const chartSvg = (samples: readonly Sample[], target: number, window: number, width: number): string => {
  const breaks = samples.filter((sample, i) => sample.isReset && i > 0).length
  const gap = Math.min(4, (width * 0.2) / Math.max(1, breaks))
  const step = Math.min(14, (width - breaks * gap) / Math.max(1, samples.length))
  const plot = CHART_H - 1
  let x = 0
  const columns = samples
    .map((sample, i) => {
      x += sample.isReset && i > 0 ? gap : 0
      const h = Math.max(1, (sample.window > 0 ? Math.min(1, sample.total / sample.window) : 0) * plot)
      const column = `<rect class="${i === samples.length - 1 ? 'now' : 'col'}" x="${px(x)}" y="${px(plot - h)}" width="${px(Math.max(1, step - GAP))}" height="${px(h)}" rx="${step > 6 ? 2 : 0}"/>`
      x += step

      return column
    })
    .join('')
  const lineY = plot - Math.min(1, window > 0 ? target / window : 1) * plot

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${CHART_H}" viewBox="0 0 ${width} ${CHART_H}">${CSS}` +
    `<line class="hs" x1="0" x2="${width}" y1="${px(lineY + 0.5)}" y2="${px(lineY + 0.5)}" stroke-dasharray="3 3"/>` +
    `${columns}<rect class="base" x="0" y="${plot}" width="${width}" height="1"/></svg>`
  )
}

export type Cells = { runs: { id: GroupId; count: number }[]; free: number; reserve: number }

/** The bar in character cells: the used count is the true share, split by largest remainder. */
export const cellsOf = (s: Snapshot, width: number): Cells => {
  const shown = s.groups.filter(group => group.tokens > 0)
  const tokens = shown.reduce((total, group) => total + group.tokens, 0)

  if (s.window <= 0) {
    return { runs: [], free: width, reserve: 0 }
  }

  const used = tokens === 0 ? 0 : Math.min(width, Math.max(1, Math.round((s.total / s.window) * width)))
  const exact = shown.map(group => (group.tokens / Math.max(1, tokens)) * used)
  const counts = exact.map(Math.floor)
  const spare = used - counts.reduce((total, count) => total + count, 0)
  exact
    .map((value, i) => ({ i, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest)
    .slice(0, spare)
    .forEach(({ i }) => {
      counts[i] = (counts[i] ?? 0) + 1
    })
  const reserve = s.total > s.window ? 0 : Math.min(width - used, Math.round((s.buffer / s.window) * width))

  return {
    runs: shown.map((group, i) => ({ id: group.id, count: counts[i] ?? 0 })).filter(run => run.count > 0),
    free: width - used - reserve,
    reserve,
  }
}
