import type { SessionContextBreakdown } from 'claude-code'

import type { Board, Detail, Group, GroupId, Reading, Row, Sample, Snapshot } from '../types'

/** Bar and table order. Messages is last, so its growth meets the free space. */
export const GROUP_ORDER: readonly GroupId[] = ['system', 'tools', 'memory', 'skills', 'other', 'messages']

export const GROUP_NAME: Record<GroupId, string> = {
  system: 'System prompt',
  tools: 'Tools',
  memory: 'Memory files',
  skills: 'Skills & agents',
  other: 'Other',
  messages: 'Messages',
}

const GROUP_OF = new Map<string, GroupId>(Object.entries({
  system_prompt: 'system',
  system_tools: 'tools',
  mcp_tools: 'tools',
  mcp_instructions: 'tools',
  memory_files: 'memory',
  skills: 'skills',
  custom_agents: 'skills',
  messages: 'messages',
}))

const MAX_ITEMS = 8
const MAX_SAMPLES = 60
const PACE_TURNS = 8
const MIN_PACE_TURNS = 3
const MAX_TURNS_LEFT = 99

const sum = (rows: readonly { tokens: number }[]): number => rows.reduce((total, row) => total + row.tokens, 0)

/** The heaviest rows first, the rest counted; null when the engine gave no list at all. */
const detailOf = (lists: readonly (readonly Row[] | undefined)[]): Detail | null => {
  if (lists.every(list => list === undefined)) {
    return null
  }

  const rows = lists
    .flatMap(list => list ?? [])
    .filter(row => row.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
  const rest = rows.slice(MAX_ITEMS)

  return { rows: rows.slice(0, MAX_ITEMS), moreCount: rest.length, moreTokens: sum(rest) }
}

/** The last two path parts on this machine; the file name alone where the pane may be stored elsewhere. */
export const memoryLabel = (path: string, isPersistedOffBox: boolean | undefined): string =>
  path
    .split(/[\\/]/)
    .filter(part => part !== '')
    .slice(isPersistedOffBox === false ? -2 : -1)
    .join('/')

/** Tools inside the window only, summed by server: an unloaded one is in the on-demand figure. */
const serversOf = (tools: SessionContextBreakdown['mcpTools'] | undefined): Row[] | undefined => {
  if (tools === undefined) {
    return undefined
  }

  const byServer = new Map<string, number>()
  tools.filter(tool => tool.isLoaded).forEach(tool => byServer.set(tool.serverName, (byServer.get(tool.serverName) ?? 0) + tool.tokens))

  return [...byServer].map(([label, tokens]) => ({ label: `${label} (MCP)`, tokens }))
}

const named = (list: readonly { name: string; tokens: number }[] | undefined): Row[] | undefined =>
  list?.map(({ name, tokens }) => ({ label: name, tokens }))

const detailFor = (id: GroupId, b: SessionContextBreakdown): Detail | null => {
  switch (id) {
    case 'system':
      return detailOf([named(b.systemPromptSections)])
    case 'tools':
      return detailOf([named(b.systemTools), serversOf(b.mcpTools)])
    case 'memory':
      return detailOf([b.memoryFiles?.map(file => ({ label: memoryLabel(file.path, b.isPersistedOffBox), tokens: file.tokens }))])
    case 'skills':
      return detailOf([named(b.skills?.skillFrontmatter), b.agents?.map(agent => ({ label: `${agent.agentType} (agent)`, tokens: agent.tokens }))])
    case 'messages':
      return detailOf([b.messageBreakdown?.toolCallsByType?.map(tool => ({ label: tool.name, tokens: tool.callTokens + tool.resultTokens }))])
    case 'other':
      return { rows: [], moreCount: 0, moreTokens: 0 }
  }
}

/** One breakdown as the mod shows it. `kind` decides what counts; `id` only names the group. */
export const snapshotOf = (b: SessionContextBreakdown, modelWindow: number, method: Snapshot['method']): Snapshot => {
  const ofKind = (kind: string) => b.categories.filter(category => category.kind === kind)
  const used = ofKind('used')
  const groups = GROUP_ORDER.map((id): Group => {
    const parts = used
      .filter(category => (GROUP_OF.get(category.id ?? '') ?? 'other') === id)
      .map(category => ({ label: category.name, tokens: category.tokens }))

    // The groups always add up to the headline, even if an engine itemizes less than it totals.
    const missing = id === 'other' ? b.totalTokens - sum(used) : 0

    if (missing > 0) {
      parts.push({ label: 'Not itemized', tokens: missing })
    }

    return { id, tokens: sum(parts), parts, detail: parts.length === 0 ? { rows: [], moreCount: 0, moreTokens: 0 } : detailFor(id, b) }
  })

  return {
    total: b.totalTokens,
    window: b.rawMaxTokens,
    modelWindow,
    threshold: b.isAutoCompactEnabled ? (b.autoCompactThreshold ?? null) : null,
    isAutoCompact: b.isAutoCompactEnabled,
    percent: b.percentage,
    isBeforeResponse: b.apiUsage === null,
    reply: b.apiUsage === null ? null : JSON.stringify(b.apiUsage),
    model: b.modelLabel ?? b.model,
    method,
    groups,
    buffer: sum(ofKind('buffer')),
    free: sum(ofKind('free')),
    deferred: sum(ofKind('deferred')),
  }
}

/** Where this window ends in practice: auto-compaction, else the window itself. */
export const targetOf = (s: Snapshot): number => s.threshold ?? s.window

// ── words ──────────────────────────────────────────────────────────────────

const unit = (value: number, round: (n: number) => number): string => {
  const oneDecimal = (n: number) => String(round(n * 10) / 10)

  if (round(value) < 1000) {
    return String(round(value))
  }

  if (round(value / 100) < 100) {
    return `${oneDecimal(value / 1000)}k`
  }

  return round(value / 1000) < 1000 ? `${round(value / 1000)}k` : `${oneDecimal(value / 1_000_000)}M`
}

export const fmtTokens = (tokens: number): string => unit(tokens, Math.round)

/** Headroom rounds down, so the room left is never overstated. */
export const fmtRoom = (tokens: number): string => unit(tokens, Math.floor)

export const fmtShare = (tokens: number, window: number): string => {
  if (tokens <= 0 || window <= 0) {
    return '0%'
  }

  const share = (tokens / window) * 100

  return share < 0.1 ? '<0.1%' : `${share.toFixed(1)}%`
}

export type Severity = 'ok' | 'warn' | 'full'

export const severityOf = (s: Snapshot): Severity => {
  const way = s.total / targetOf(s)

  return way >= 0.9 ? 'full' : way >= 0.75 ? 'warn' : 'ok'
}

/** How much room is left, in words: the overage wins, then the threshold, then the window. */
export const roomText = (s: Snapshot): string => {
  if (s.total > s.window) {
    return `over by ${fmtTokens(s.total - s.window)}`
  }

  const room = targetOf(s) - s.total

  if (s.threshold !== null) {
    return room <= 0 ? 'auto-compact due' : `${fmtRoom(room)} to auto-compact`
  }

  return room <= 0 ? 'at the limit' : `${fmtRoom(room)} to the limit`
}

/** The warning word; nothing when there is room, or when the room text already says it. */
export const stateWord = (s: Snapshot): string => {
  const severity = severityOf(s)

  return s.total >= targetOf(s) || severity === 'ok' ? '' : severity === 'full' ? 'nearly full' : 'filling up'
}

const approx = (s: Snapshot): string => (s.isBeforeResponse ? '~' : '')

export const percentText = (s: Snapshot): string => `${approx(s)}${s.percent}% full`
export const fractionText = (s: Snapshot): string => `${approx(s)}${fmtTokens(s.total)} / ${fmtTokens(s.window)}`
export const unsettledText = (s: Snapshot): string => `~${fmtTokens(s.total)} tokens · window known after the first reply`

/** What stands in for the figures when there are none, or null when there are. */
export const absentText = (reading: Reading): string | null =>
  reading.phase === 'waiting' ? 'reading…' : reading.phase === 'failed' ? 'could not be read' : null

/** The whole row as words: the collapsed band, and the drawing's alt text. */
export const bandText = (reading: Reading, isSettled: boolean): string => {
  if (reading.snap === null) {
    return `Context · ${absentText(reading)}`
  }

  const s = reading.snap
  const figures = isSettled ? [percentText(s), roomText(s), stateWord(s)] : [unsettledText(s)]

  return ['Context', reading.phase === 'stale' ? 'last read failed' : '', ...figures].filter(word => word !== '').join(' · ')
}

export const methodText = (s: Snapshot): string =>
  [
    s.method === 'full' ? 'Counted with the token-count API where possible' : 'Estimated on this machine',
    ...(s.isBeforeResponse ? ['no reply yet, so the total is an estimate too'] : []),
  ].join('; ')

/** Why the status line's percent differs, when the two windows do. */
export const windowNote = (s: Snapshot): string | null =>
  s.modelWindow > 0 && s.modelWindow !== s.window
    ? `The status line divides by the model's full ${fmtTokens(s.modelWindow)} window, so its percent can differ.`
    : null

// ── turns ──────────────────────────────────────────────────────────────────

/** `turns` turn ends that one read answered: each is a sample, so each still counts in the pace. */
export const addSamples = (samples: readonly Sample[], s: Snapshot, turns: number, isReset: boolean): Sample[] =>
  [
    ...samples,
    ...Array.from({ length: turns }, (_, i): Sample => ({ total: s.total, window: s.window, target: targetOf(s), isReset: isReset && i === 0 })),
  ].slice(-MAX_SAMPLES)

/** The trailing samples of one window: nothing before a compaction, or before the window or target moved. */
const currentRun = (samples: readonly Sample[], s: Snapshot): Sample[] => {
  const run: Sample[] = []

  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const sample = samples[i]

    if (sample === undefined || sample.window !== s.window || sample.target !== targetOf(s)) {
      break
    }

    run.unshift(sample)

    if (sample.isReset) {
      break
    }
  }

  return run
}

/** Turns left at the mean growth of the last turns, flat ones included; null when there is no honest answer. */
export const turnsLeft = (samples: readonly Sample[], s: Snapshot): number | null => {
  const run = currentRun(samples, s).slice(-(PACE_TURNS + 1))
  const turns = run.length - 1
  const growth = turns < MIN_PACE_TURNS ? 0 : ((run[turns]?.total ?? 0) - (run[0]?.total ?? 0)) / turns
  const left = growth > 0 ? Math.floor((targetOf(s) - s.total) / growth) : 0

  return left >= 1 && left <= MAX_TURNS_LEFT ? left : null
}

export const paceText = ({ samples, isAfterCompaction }: Board, s: Snapshot): string | null => {
  const left = isAfterCompaction ? null : turnsLeft(samples, s)

  return left === null ? null : `about ${left} ${left === 1 ? 'turn' : 'turns'} left at this pace`
}
