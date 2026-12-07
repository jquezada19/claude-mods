import type { EngineInterface, Register } from 'claude-code'

import type { Board, Group, GroupId, Row, Snapshot } from '../types'
import { BAND_BAR_H, CHART_H, COLORS, FILLS, GAUGE, PANE_BAR_H, barSvg, cellsOf, chartSvg, gaugeChar, gaugeSvg, markSvg } from './draw'
import {
  GROUP_NAME,
  absentText,
  addSamples,
  bandText,
  fmtShare,
  fmtTokens,
  fractionText,
  methodText,
  paceText,
  percentText,
  roomText,
  severityOf,
  snapshotOf,
  stateWord,
  targetOf,
  unsettledText,
  windowNote,
} from './model'

const BOARD = { plugin: 'context-map', key: 'board' } as const
const OPEN = { plugin: 'context-map', key: 'open' } as const

export const PANE = 'context'
export const COMMAND = 'ctx'
const BLANK: Board = { reading: { phase: 'waiting', snap: null }, isSettled: false, samples: [], isAfterCompaction: false, count: 'idle' }

// The compaction hook can resolve before the engine installs the new transcript, and no event says when it has.
const FIRST_LOOK_MS = 300
const LAST_LOOK_MS = 2_000
const READ_LIMIT_MS = 15_000

// The desktop stacks the band's rows with its own gap and drops a row's vertical
// margins, so a row is tightened by its own height: a box shorter than its line,
// the line centred across it. The terminal has no gap to take back.
const TIGHT_ROW = 0.6
const tightRow = (surface: string): { height?: number; alignItems?: 'center' } =>
  surface === 'desktop' ? { height: TIGHT_ROW, alignItems: 'center' } : {}

/** Rises when the conversation is replaced; nothing begun under an older number is written. */
let epoch = 0
/** The epoch whose reader is running, or -1: one read at a time, and an old one never blocks a new window. */
let readerEpoch = -1
let wantsAnother = false
let wantsRecount = false
/** Claimed as Recount is pressed, so two presses in one tick are one count. */
let isCounting = false
/** Main-thread turn ends no sample has been taken for yet; a failed read leaves them for the next. */
let turnsEnded = 0
/**
 * The conversation was replaced and no read of the new one has landed. `oldReply` is the reply the old one
 * ended on: a read that still carries it saw the old transcript (seen live 2026-12-06, 300 ms after a /compact).
 */
let change: { oldReply: string | null; isLastLook: boolean } | null = null
/** What the local estimate said when a recount was taken: the recount stands while it still says that. */
let recountBasis: string | null = null
/** Kept here too: `/clear` can start a new session's state, while the process has already settled its window. */
let hasSettled = false

/** Reads, applies and writes the board, again on a miss; false once the conversation it was for is gone. */
const commit = async ($: EngineInterface, mine: number, fn: (board: Board) => Board): Promise<boolean> => {
  for (;;) {
    const { value: board = BLANK, version } = await $.state.get(BOARD)

    if (epoch !== mine) {
      return false
    }

    const next = fn(board)

    if (JSON.stringify(next) === JSON.stringify(board)) {
      return true
    }

    if ((await $.state.set(BOARD, next, { ifVersion: version })).isSet) {
      return true
    }
  }
}

const askEngine = async ($: EngineInterface, method: Snapshot['method']): Promise<Snapshot | null> => {
  try {
    const { context } = await $.session.usage({ breakdown: method })

    return context.breakdown === undefined ? null : snapshotOf(context.breakdown, context.window, method)
  } catch {
    return null
  }
}

/** Null when the engine has no breakdown, fails, or does not answer in time: a hung read must not stop the next. */
const readBreakdown = ($: EngineInterface, method: Snapshot['method']): Promise<Snapshot | null> =>
  new Promise(resolve => {
    const limit = $.clock.after(READ_LIMIT_MS, () => resolve(null))
    void askEngine($, method).then(snap => {
      limit.cancel()
      resolve(snap)
    })
  })

/** Whether a read begun under `seen` shows the conversation that replaced the old one. */
const isNewWindow = (seen: NonNullable<typeof change>, snap: Snapshot): boolean =>
  seen.isLastLook ? snap.reply === null || snap.reply !== seen.oldReply : snap.reply === null && seen.oldReply !== null

/** One read, published whole or not at all. */
const readOnce = async ($: EngineInterface, method: Snapshot['method']): Promise<void> => {
  const mine = epoch
  const turns = turnsEnded
  const seen = change === null ? null : { ...change }
  const isRecount = method === 'full'
  const local = await readBreakdown($, 'summary')
  const snap = isRecount && local !== null ? await readBreakdown($, 'full') : local

  if (epoch !== mine) {
    return
  }

  if (isRecount) {
    isCounting = false
  }

  if (snap === null || local === null) {
    // While the conversation is being replaced an engine may have no answer yet; only the last look calls it failed.
    const isEarly = seen !== null && !seen.isLastLook
    await commit($, mine, board => ({
      ...board,
      reading: board.reading.snap === null ? (isEarly ? board.reading : { phase: 'failed', snap: null }) : local === null ? { phase: 'stale', snap: board.reading.snap } : board.reading,
      count: isRecount ? 'failed' : board.count,
    }))

    return
  }

  if (seen !== null && !isNewWindow(seen, snap)) {
    if (isRecount) {
      await commit($, mine, board => ({ ...board, count: 'idle' }))
    }

    return
  }

  const basis = JSON.stringify(local)
  const isStanding = !isRecount && basis === recountBasis
  const isDone = await commit($, mine, board => {
    const isSettled = board.isSettled || hasSettled || !snap.isBeforeResponse
    const isSampled = isSettled && turns > 0
    const kept = isStanding && board.reading.snap?.method === 'full' ? board.reading.snap : snap

    return {
      reading: { phase: 'ready', snap: kept },
      isSettled,
      samples: isSampled ? addSamples(board.samples, snap, turns, board.isAfterCompaction) : board.samples,
      isAfterCompaction: board.isAfterCompaction && !isSampled,
      count: isCounting ? 'running' : 'idle',
    }
  })

  if (!isDone) {
    return
  }

  change = null
  recountBasis = isRecount || isStanding ? basis : null
  hasSettled = hasSettled || !snap.isBeforeResponse
  turnsEnded -= turns
}

/** Reads now, or once more when the read in flight ends. */
const refresh = async ($: EngineInterface): Promise<void> => {
  if (readerEpoch === epoch) {
    wantsAnother = true

    return
  }

  const mine = epoch
  readerEpoch = mine

  try {
    do {
      const method = wantsRecount ? 'full' : 'summary'
      wantsAnother = false
      wantsRecount = false
      await readOnce($, method).catch(() => undefined)
    } while (epoch === mine && (wantsAnother || wantsRecount))
  } finally {
    if (readerEpoch === mine) {
      readerEpoch = -1
    }
  }
}

/** For the engine's events: never awaited by one, never failing one. */
const refreshSoon = ($: EngineInterface): void => {
  void refresh($).catch(() => undefined)
}

const recount = async ($: EngineInterface): Promise<void> => {
  if (isCounting) {
    return
  }

  const mine = epoch
  isCounting = true

  try {
    if (!(await commit($, mine, board => ({ ...board, count: 'running' })))) {
      return
    }
  } catch {
    // Nothing was started, so the next press must be able to; a newer window's claim is not this one's to drop.
    isCounting = isCounting && epoch !== mine

    return
  }

  wantsRecount = true
  await refresh($)
}

/** The conversation was replaced: its figures go, and so does any read that began before. */
const startOver = async ($: EngineInterface, isNewConversation: boolean): Promise<void> => {
  epoch += 1
  const mine = epoch
  // Replaced again before the last replacement was read: the reply to refuse is still the one before both.
  const mark = { oldReply: change?.oldReply ?? null, isLastLook: false }
  change = mark
  wantsAnother = false
  wantsRecount = false
  isCounting = false
  recountBasis = null
  turnsEnded = 0
  // Armed before any write, so a failed one still leaves the new window two reads to recover by.
  $.clock.after(FIRST_LOOK_MS, () => {
    if (epoch === mine) {
      refreshSoon($)
    }
  })
  $.clock.after(LAST_LOOK_MS, () => {
    if (epoch === mine) {
      mark.isLastLook = true
      refreshSoon($)
    }
  })
  await commit($, mine, board => {
    mark.oldReply = board.reading.snap?.reply ?? mark.oldReply

    return {
      reading: { phase: 'waiting', snap: null },
      isSettled: board.isSettled,
      samples: isNewConversation ? [] : board.samples,
      isAfterCompaction: !isNewConversation,
      count: 'idle',
    }
  })
}

/** Opens the pane, or closes it when it is up; true when it ends up open. */
export const togglePane = async ($: EngineInterface): Promise<boolean> => {
  if ((await $.ui.panes()).some(pane => pane.id === PANE)) {
    await $.ui.close({ id: PANE })

    return false
  }

  await $.ui.open({ id: PANE, title: 'Context' })
  refreshSoon($)

  return true
}

const toggleGroup = async ($: EngineInterface, id: GroupId): Promise<void> => {
  for (;;) {
    const { value: open = [], version } = await $.state.get(OPEN)
    const next = open.includes(id) ? open.filter(other => other !== id) : [...open, id]

    if ((await $.state.set(OPEN, next, { ifVersion: version })).isSet) {
      return
    }
  }
}

const stateColor = (s: Snapshot): 'error' | 'warning' | undefined => {
  const severity = severityOf(s)

  return severity === 'full' ? 'error' : severity === 'warn' ? 'warning' : undefined
}

/** The band title's colour, in the words and colours the cache and usage rows use. */
const tintOf = (s: Snapshot): keyof typeof FILLS => {
  const severity = severityOf(s)

  return severity === 'full' ? 'red' : severity === 'warn' ? 'yellow' : 'green'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)

    try {
      await $.command.register({ name: COMMAND, description: 'Show or hide the Context pane: how full the window is, what fills it, and the room before auto-compaction' })
    } catch {
      // No slash command; the band's button still opens the pane.
    }

    // A reload starts the module over while its state stays: a recount it was running is gone.
    await commit($, epoch, board => ({ ...board, count: 'idle' })).catch(() => false)
    refreshSoon($)

    return started
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('context')) {
      refreshSoon($)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    const started = await next(e)

    if (e.agentId === undefined) {
      refreshSoon($)
    }

    return started
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const mine = epoch
    const done = await next(e)

    if (e.agentId === undefined) {
      // A turn of a conversation replaced meanwhile is not one of the new window's.
      turnsEnded += epoch === mine ? 1 : 0
      refreshSoon($)
    }

    return done
  }).catch(($, e, next) => next(e))

  on('session.compact', async ($, e, next) => {
    const result = await next(e)

    if (e.agentId === undefined && e.trigger !== 'precompute' && result.skip === undefined) {
      await startOver($, false).catch(() => undefined)
    }

    return result
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      await startOver($, true).catch(() => undefined)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async $ => {
    try {
      return { text: (await togglePane($)) ? 'Context pane opened.' : 'Context pane closed.' }
    } catch {
      return { text: 'Context pane: this surface could not open or close it.' }
    }
  })

  // /model and the like can move the window without moving the fill, which no usage event reports.
  on('command.run', async ($, e, next) => {
    const result = await next(e)

    if (e.command !== COMMAND) {
      refreshSoon($)
    }

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const { value: board = BLANK } = await $.state.get(BOARD)
    const { value: open = [] } = await $.state.get(OPEN)
    const { reading, isSettled, samples } = board
    const s = reading.snap

    if (s === null) {
      return (
        <Box padding={1}>
          <Text dimColor>Context · {absentText(reading)}</Text>
        </Box>
      )
    }

    const isDesktop = e.surface === 'desktop'
    const columns = Math.max(20, Math.min(isDesktop ? 100 : 60, (e.props.bodyColumns || 44) - 2))
    const width = columns * 8
    const pace = paceText(board, s)
    const word = stateWord(s)
    const color = stateColor(s)
    const note = windowNote(s)

    const bar = () => {
      if (isDesktop) {
        const { Svg } = $.ui.resolve({ ...e, surface: 'desktop' })

        return <Svg source={barSvg(s, width, PANE_BAR_H)} alt={bandText(reading, isSettled)} width={width} height={PANE_BAR_H} />
      }

      const cells = cellsOf(s, columns)

      return (
        <Text wrap="clip">
          {cells.runs.map(run => (
            <Text key={run.id} color={COLORS[run.id].dark}>
              {'█'.repeat(run.count)}
            </Text>
          ))}
          <Text dimColor>{'░'.repeat(cells.free) + '▒'.repeat(cells.reserve)}</Text>
        </Text>
      )
    }

    const mark = (id: GroupId) => {
      if (isDesktop) {
        const { Svg } = $.ui.resolve({ ...e, surface: 'desktop' })

        return <Svg source={markSvg(id)} alt=" " width={10} height={10} />
      }

      return <Text color={COLORS[id].dark}>■</Text>
    }

    const figures = (tokens: number, isQuiet: boolean) => (
      <Box flexDirection="row" flexShrink={0}>
        <Box width={8} justifyContent="flex-end">
          <Text tabular dimColor={isQuiet}>
            {fmtTokens(tokens)}
          </Text>
        </Box>
        {isSettled && columns >= 36 ? (
          <Box width={8} justifyContent="flex-end">
            <Text tabular dimColor>
              {fmtShare(tokens, s.window)}
            </Text>
          </Box>
        ) : null}
      </Box>
    )

    const quietRow = (key: string, row: Row, indent: number) => (
      <Box key={key} flexDirection="row" justifyContent="space-between" width={columns}>
        <Box flexShrink={1} overflow="hidden" paddingLeft={indent}>
          <Text dimColor wrap="truncate-end">
            {row.label}
          </Text>
        </Box>
        {figures(row.tokens, true)}
      </Box>
    )

    const opened = (group: Group) => {
      const { parts, detail } = group
      const listed = detail === null ? 0 : detail.rows.reduce((total, row) => total + row.tokens, detail.moreTokens)
      const hasParts = group.id === 'other' || parts.length > 1
      const hasItems = detail !== null && detail.rows.length > 0

      return (
        <Box key={`${group.id}:open`} flexDirection="column" paddingBottom={1}>
          {hasParts ? parts.map((row, i) => quietRow(`part:${i}`, row, 4)) : null}
          {hasItems && group.id === 'messages' ? (
            <Box paddingLeft={4}>
              <Text dimColor>Tool calls and results, estimated</Text>
            </Box>
          ) : null}
          {hasItems && hasParts ? (
            <Box paddingLeft={4}>
              <Text dimColor>Largest items</Text>
            </Box>
          ) : null}
          {detail?.rows.map((row, i) => quietRow(`item:${i}`, row, 6))}
          {detail !== null && detail.moreCount > 0 ? quietRow('more', { label: `+${detail.moreCount} more`, tokens: detail.moreTokens }, 6) : null}
          {detail === null ? (
            <Box paddingLeft={4}>
              <Text dimColor>No finer detail from this build</Text>
            </Box>
          ) : null}
          {group.id === 'messages' && detail !== null && listed < group.tokens ? (
            <Box paddingLeft={4}>
              <Text dimColor>{hasItems ? 'The rest is text and attachments.' : 'Text and attachments.'}</Text>
            </Box>
          ) : null}
        </Box>
      )
    }

    const groups = s.groups.filter(group => group.id !== 'other' || group.tokens > 0)

    return (
      <Box flexDirection="column" paddingX={1} paddingY="sm" gap="md">
        <Box flexDirection="column">
          <Box flexDirection="row" alignItems="flex-end" flexWrap="wrap" columnGap={2}>
            <Text size="title" weight="semibold" tabular>
              {isSettled ? percentText(s) : `~${fmtTokens(s.total)} tokens`}
            </Text>
            <Text dimColor tabular>
              {isSettled ? `${fractionText(s)} tokens · ${s.model}` : s.model}
            </Text>
          </Box>
          {isSettled ? (
            <Text>
              <Text color={color} weight="medium">
                {[roomText(s), word].filter(part => part !== '').join(' · ')}
              </Text>
              <Text dimColor>{[s.isAutoCompact ? '' : ' · auto-compact is off', pace === null ? '' : ` · ${pace}`].join('')}</Text>
            </Text>
          ) : (
            <Text dimColor>window known after the first reply</Text>
          )}
          {reading.phase === 'stale' ? <Text color="warning">last read failed; these are the figures before it</Text> : null}
        </Box>

        {isSettled ? bar() : null}

        <Box flexDirection="column" rowGap="xs">
          {groups.map(group => (
            <Box key={group.id} flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between" width={columns}>
                <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1} overflow="hidden">
                  {mark(group.id)}
                  <Button
                    key={`toggle:${group.id}`}
                    label={`${GROUP_NAME[group.id]} ${open.includes(group.id) ? '▾' : '▸'}`}
                    plain
                    onPress={() => void toggleGroup($, group.id).catch(() => undefined)}
                  />
                </Box>
                {figures(group.tokens, false)}
              </Box>
              {open.includes(group.id) ? opened(group) : null}
            </Box>
          ))}
          {isSettled ? quietRow('free', { label: 'Free', tokens: s.free }, 2) : null}
          {isSettled && s.buffer > 0 ? quietRow('reserve', { label: 'Auto-compact reserve', tokens: s.buffer }, 2) : null}
        </Box>

        {isDesktop && isSettled && samples.length >= 2
          ? (() => {
              const { Svg } = $.ui.resolve({ ...e, surface: 'desktop' })

              return (
                <Box flexDirection="column" gap="xs">
                  <Text dimColor size="footnote">
                    Fill at the end of each turn
                  </Text>
                  <Svg
                    source={chartSvg(samples, targetOf(s), s.window, width)}
                    alt={`Fill at the end of the last ${samples.length} turns, the latest ${fmtShare(samples.at(-1)?.total ?? 0, samples.at(-1)?.window ?? 0)}; the dashed line is ${s.threshold === null ? 'the limit' : 'auto-compact'}`}
                    width={width}
                    height={CHART_H}
                  />
                </Box>
              )
            })()
          : null}

        <Box flexDirection="column">
          {s.deferred > 0 ? (
            <Text dimColor size="footnote">
              Loads on demand, not in the window: {fmtTokens(s.deferred)}
            </Text>
          ) : null}
          {note !== null && isSettled ? (
            <Text dimColor size="footnote">
              {note}
            </Text>
          ) : null}
          <Text dimColor size="footnote">
            {methodText(s)}.{board.count === 'failed' ? ' Recount failed.' : ''}
          </Text>
          <Box flexDirection="row" paddingTop="sm">
            <Button key="recount" label={board.count === 'running' ? 'Counting…' : 'Recount'} variant="secondary" onPress={() => void recount($).catch(() => undefined)} />
          </Box>
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const { Box, Text, Button } = $.ui.resolve(e)
    const { value: { reading, isSettled } = BLANK } = await $.state.get(BOARD)
    const s = reading.snap

    if (e.props.isCollapsed) {
      return <Text dimColor>{bandText(reading, isSettled)}</Text>
    }

    const columns = e.props.bodyColumns || 100
    const tight = tightRow(e.surface)
    const details = <Button key="context-open" label="Details" plain dimColor onPress={() => void togglePane($).catch(() => undefined)} />

    if (s === null || !isSettled) {
      return (
        <Box flexDirection="row" gap={1} {...tight}>
          <Text dimColor bold>
            ○ CONTEXT
          </Text>
          <Text dimColor wrap="truncate-end">
            {s === null ? absentText(reading) : `${reading.phase === 'stale' ? 'last read failed · ' : ''}${unsettledText(s)}`}
          </Text>
          {details}
        </Box>
      )
    }

    const word = stateWord(s)
    const tint = tintOf(s)
    const share = s.window > 0 ? s.total / s.window : 0

    const gauge = () => {
      if (e.surface === 'desktop') {
        const { Svg } = $.ui.resolve({ ...e, surface: 'desktop' })

        return <Svg source={gaugeSvg(share, FILLS[tint])} alt={percentText(s)} width={GAUGE} height={GAUGE} />
      }

      return (
        <Text color={tint} bold>
          {gaugeChar(share)}
        </Text>
      )
    }

    const bar = () => {
      if (e.surface === 'desktop') {
        const { Svg } = $.ui.resolve({ ...e, surface: 'desktop' })
        const width = Math.max(96, Math.min(280, (columns - 56) * 4))

        return <Svg source={barSvg(s, width, BAND_BAR_H)} alt={bandText(reading, isSettled)} width={width} height={BAND_BAR_H} />
      }

      const cells = cellsOf(s, 24)

      return (
        <Text wrap="clip">
          {cells.runs.map(run => (
            <Text key={run.id} color={COLORS[run.id].dark}>
              {'█'.repeat(run.count)}
            </Text>
          ))}
          <Text dimColor>{'░'.repeat(cells.free) + '▒'.repeat(cells.reserve)}</Text>
        </Text>
      )
    }

    return (
      <Box flexDirection="row" alignItems="center" gap={1} {...tight}>
        {/* One box for the gauge, word, bar and figures: the desktop re-homes the loose
            children of a row that ends in a Button onto the text baseline, which drops
            the bar under the word. Inside this box the centring is the mod's own. */}
        <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={0}>
          <Box flexShrink={0} alignItems="center">
            {gauge()}
            {columns >= 60 ? (
              <Text color={tint} bold>
                {' CONTEXT'}
              </Text>
            ) : null}
          </Box>
          {columns >= (e.surface === 'desktop' ? 64 : 88) ? bar() : null}
          <Text tabular wrap="truncate-end">
            {reading.phase === 'stale' ? <Text color="warning">last read failed · </Text> : null}
            <Text color={tint} bold>
              {percentText(s).replace(/ full$/, '')}
            </Text>
            <Text color={tint}> full</Text>
            <Text dimColor> · </Text>
            <Text color={tint === 'green' ? undefined : tint} dimColor={tint === 'green'}>
              {[roomText(s), word].filter(part => part !== '').join(' · ')}
            </Text>
            {columns >= 110 ? <Text dimColor> · {fractionText(s)}</Text> : null}
          </Text>
        </Box>
        {details}
      </Box>
    )
  })
}
