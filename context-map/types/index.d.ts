export type GroupId = 'system' | 'tools' | 'memory' | 'skills' | 'other' | 'messages'

export type Row = { label: string; tokens: number }

/** The heaviest items of a group, and what was left off the end. */
export type Detail = { rows: Row[]; moreCount: number; moreTokens: number }

export type Group = {
  id: GroupId
  tokens: number
  /** The engine's own categories in this group, by the engine's label. */
  parts: Row[]
  /** Null when the engine itemized nothing for this group. */
  detail: Detail | null
}

/** Everything on screen comes from one of these: one read, never two mixed. */
export type Snapshot = {
  total: number
  /** The window the engine compacts in (`rawMaxTokens`), the denominator `/context` uses. */
  window: number
  /** The model's own window, which the status line divides by. */
  modelWindow: number
  /** Where auto-compaction fires; null when it is off or the engine did not say. */
  threshold: number | null
  isAutoCompact: boolean
  /** The engine's whole percentage, past 100 when over. */
  percent: number
  /** No API response in this window yet, so the total itself is an estimate. */
  isBeforeResponse: boolean
  /** The last reply's token counts, as one string: which reply this read had seen. Null before one. */
  reply: string | null
  model: string
  method: 'summary' | 'full'
  groups: Group[]
  buffer: number
  free: number
  /** Tool schemas that load on demand, outside the window. */
  deferred: number
}

/**
 * `waiting`: no figures yet, a read is due. `ready`: the snapshot is the newest read.
 * `stale`: the newest read failed, the snapshot is the one before. `failed`: it failed and there is none.
 */
export type Reading =
  | { phase: 'waiting' | 'failed'; snap: null }
  | { phase: 'ready' | 'stale'; snap: Snapshot }

/** The fill at one main-thread turn's end. */
export type Sample = {
  total: number
  window: number
  target: number
  /** The first one after a compaction. */
  isReset: boolean
}

/** Everything the mod draws from, in one value, so a drawing never pairs two reads. */
export type Board = {
  reading: Reading
  /** A reply has been seen, so the engine has settled the window's size. */
  isSettled: boolean
  samples: Sample[]
  /** A compaction has happened since the last sample: the samples belong to the window before. */
  isAfterCompaction: boolean
  count: 'idle' | 'running' | 'failed'
}

declare module 'claude-code' {
  interface PluginState {
    'context-map': {
      board: Board
      open: GroupId[]
    }
  }
}
