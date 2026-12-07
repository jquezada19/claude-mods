import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionContextBreakdown } from 'claude-code'

import type { Board } from '../types'
import { gaugeChar, gaugeSvg } from '../hooks/draw'
import { FULL, START, SUMMARY } from './fixture'

declare const setTimeout: (callback: () => void, ms: number) => unknown

const EMPTY = { type: 'Box', props: {}, children: [] } as never
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const MESSAGES = [{ role: 'user', text: 'summary', toolUses: [], toolResults: [] }]
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 15))

/** The engine beneath the mod: the clock, the breakdown it answers, the panes, and what the mod stored. */
const world = (on: On) => {
  const clock = mock.clock(on, { now: 0 })
  const it = {
    clock,
    now: SUMMARY as SessionContextBreakdown | undefined,
    fails: false,
    asked: [] as string[],
    /** Holds the next answers of this method until released. */
    hold: null as null | { method: string; until: Promise<void> },
    skip: false,
    isStateBroken: false,
    state: new Map<string, unknown>(),
    panes: new Set<string>(),
  }
  on('state.set', (_, e, next) => {
    if (it.isStateBroken) {
      return { deny: 'no state' } as never
    }

    it.state.set(e.key, e.value)

    return next(e)
  })
  on('session.start', () => ({ cwd: '/t' }) as never)
  on('session.end', (_, e) => ({ sessionId: e.sessionId }) as never)
  on('session.measure', (_, e) => ({ changed: e.changed }) as never)
  on('command.register', (_, e) => ({ value: { command: e.name } }) as never)
  on('command.run', () => ({ text: 'ok' }) as never)
  on('turn.start', (_, e) => ({ text: e.text }) as never)
  on('turn.complete', () => ({ text: '' }))
  on('session.compact', () => (it.skip ? { skip: 'no' } : { messages: MESSAGES }) as never)
  on('session.usage', async (_, e) => {
    const method = (e as { breakdown?: string }).breakdown ?? ''
    it.asked.push(method)
    const answer = method === 'full' && it.now === SUMMARY ? FULL : it.now
    const isFailing = it.fails

    if (it.hold !== null && it.hold.method === method) {
      const { until } = it.hold
      it.hold = null
      await until
    }

    if (isFailing) {
      throw new Error('no usage')
    }

    return { value: { startedAt: 0, context: { window: 1_000_000, ...(answer === undefined ? {} : { breakdown: answer }) }, rateLimits: [], cost: { usd: 0 } } } as never
  })
  on('ui.open', (_, e) => {
    it.panes.add(e.id)

    return { value: { isPlaced: true } } as never
  })
  on('ui.close', (_, e) => {
    it.panes.delete(e.id)

    return { value: undefined } as never
  })
  on('ui.panes', () => ({ value: [...it.panes].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })) }) as never)
  on('ui.render', () => EMPTY)

  return it
}

type World = ReturnType<typeof world>
const board = (it: World) => it.state.get('board') as Board
const reading = (it: World) => board(it).reading
const samples = (it: World) => board(it).samples
const gate = () => {
  let open = () => {}
  const until = new Promise<void>(resolve => {
    open = resolve
  })

  return { until, open }
}

const start = async ($: Engine) => {
  await $.session.start({ cwd: '/t' } as never)
  await settle()
}
const turn = async ($: Engine, agentId?: string) => {
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', ...(agentId === undefined ? {} : { agentId }) } as never)
  await settle()
}
const compact = ($: Engine, over: object = {}) => $.session.compact({ trigger: 'auto', messages: MESSAGES, ...over } as never)
const total = (n: number, over: Partial<SessionContextBreakdown> = {}): SessionContextBreakdown => ({ ...SUMMARY, totalTokens: n, ...over })

test('a start reads once, locally, and publishes the whole snapshot', async ($, on) => {
  const it = world(on)
  await start($)
  expect(it.asked).toEqual(['summary'])
  expect(reading(it)).toMatchObject({ phase: 'ready', snap: { total: 53_678, window: 400_000, threshold: 367_000, method: 'summary' } })
})

test('the window counts as settled only once a reply has been seen', async ($, on) => {
  const it = world(on)
  it.now = START
  await start($)
  await turn($)
  expect(board(it).isSettled).toBe(false)
  expect(samples(it)).toEqual([])
  it.now = SUMMARY
  await turn($)
  expect(board(it).isSettled).toBe(true)
  expect(samples(it).map(s => s.total)).toEqual([53_678])
})

test('a same-total change of threshold is published', async ($, on) => {
  const it = world(on)
  await start($)
  it.now = total(53_678, { autoCompactThreshold: 300_000 })
  await turn($)
  expect(reading(it).snap?.threshold).toBe(300_000)
})

test('subagent turns take no sample', async ($, on) => {
  const it = world(on)
  await start($)
  await turn($, 'sub')
  expect(samples(it)).toEqual([])
})

test('a failed or absent read keeps the figures and says so, then recovers', async ($, on) => {
  const it = world(on)
  await start($)
  it.fails = true
  await turn($)
  expect(reading(it)).toMatchObject({ phase: 'stale', snap: { total: 53_678 } })
  it.fails = false
  it.now = undefined
  await turn($)
  expect(reading(it).phase).toBe('stale')
  it.now = SUMMARY
  await turn($)
  expect(reading(it).phase).toBe('ready')
})

test('a first read that fails has no figures to show', async ($, on) => {
  const it = world(on)
  it.fails = true
  await start($)
  expect(reading(it)).toEqual({ phase: 'failed', snap: null })
})

test('a read begun before a compaction is dropped when it lands after it', async ($, on) => {
  const it = world(on)
  await start($)
  const g = gate()
  it.now = total(360_000)
  it.hold = { method: 'summary', until: g.until }
  await turn($)
  await compact($)
  expect(reading(it)).toEqual({ phase: 'waiting', snap: null })
  it.now = total(30_000, { apiUsage: null })
  await it.clock.advance(300)
  await settle()
  expect(reading(it).snap?.total).toBe(30_000)
  g.open()
  await settle()
  expect(reading(it).snap?.total).toBe(30_000)
  expect(samples(it).some(s => s.total === 360_000)).toBe(false)
})

test('after a compaction the old transcript is not shown again, even if its total moved', async ($, on) => {
  const it = world(on)
  await start($)
  await compact($)
  it.now = total(54_492)
  await it.clock.advance(300)
  await settle()
  expect(reading(it).phase).toBe('waiting')
  it.now = total(20_000, { apiUsage: null })
  await it.clock.advance(1_700)
  await settle()
  expect(reading(it)).toMatchObject({ phase: 'ready', snap: { total: 20_000, isBeforeResponse: true } })
  expect(board(it).isSettled).toBe(true)
  await turn($)
  expect(samples(it).at(-1)).toMatchObject({ total: 20_000, isReset: true })
})

test('the old transcript is never published, however late it still answers', async ($, on) => {
  const it = world(on)
  await start($)
  const g = gate()
  await compact($)
  it.hold = { method: 'summary', until: g.until }
  await it.clock.advance(300)
  await it.clock.advance(1_700)
  g.open()
  await settle()
  expect(reading(it).phase).toBe('waiting')
  it.now = total(22_000, { apiUsage: { ...SUMMARY.apiUsage!, output_tokens: 999 } })
  await turn($)
  expect(reading(it)).toMatchObject({ phase: 'ready', snap: { total: 22_000 } })
})

test('a clear before any reply waits for the last look', async ($, on) => {
  const it = world(on)
  it.now = START
  await start($)
  await $.session.end({ reason: 'clear', sessionId: 's' } as never)
  await it.clock.advance(300)
  await settle()
  expect(reading(it).phase).toBe('waiting')
  await it.clock.advance(1_700)
  await settle()
  expect(reading(it).phase).toBe('ready')
})

test('a read that never answers is given up, and the next one lands', async ($, on) => {
  const it = world(on)
  await start($)
  it.hold = { method: 'summary', until: new Promise(() => {}) }
  it.now = total(60_000)
  await turn($)
  await it.clock.advance(15_000)
  await settle()
  expect(reading(it).phase).toBe('stale')
  await turn($)
  expect(reading(it)).toMatchObject({ phase: 'ready', snap: { total: 60_000 } })
  expect(samples(it).length).toBe(2)
})

test('a precomputed, skipped or subagent compaction changes nothing', async ($, on) => {
  const it = world(on)
  await start($)
  await compact($, { trigger: 'precompute' })
  await compact($, { agentId: 'sub' })
  it.skip = true
  await compact($)
  expect(reading(it).phase).toBe('ready')
})

test('/clear empties the samples and the figures', async ($, on) => {
  const it = world(on)
  await start($)
  await turn($)
  expect(samples(it).length).toBe(1)
  await $.session.end({ reason: 'clear', sessionId: 's' } as never)
  expect(samples(it)).toEqual([])
  expect(reading(it).phase).toBe('waiting')
})

test('turn ends during a read share the next one, and each leaves a sample', async ($, on) => {
  const it = world(on)
  await start($)
  const g = gate()
  it.hold = { method: 'summary', until: g.until }
  await turn($)
  await turn($)
  await turn($)
  g.open()
  await settle()
  expect(samples(it).length).toBe(3)
  expect(it.asked.length).toBe(3)
})

type Found = { text?: string; props: Record<string, unknown> }
/** One of the mod's two drawings, mounted: its words, labels and pictures, and a press by key. */
const draw = async ($: Engine, component: 'Pane' | 'AbovePrompt', surface: (typeof SURFACES)[number], props: object = {}) => {
  const ui = (await $.ui.mount({
    plugin: 'context-map',
    surface,
    component,
    ...(component === 'Pane'
      ? { requestId: 'context', props: { title: 'Context', isFocused: false, bodyColumns: 60, placement: 'dock', ...props } }
      : { props: { hasSurvey: false, isWorking: false, bodyColumns: 120, ...props } }),
  } as never)) as never as { findAll: (q: { type: string }) => Promise<Found[]>; press: (t: { key: string }) => Promise<unknown>; unmount: () => Promise<void> }
  const words = async () => (await ui.findAll({ type: 'Text' })).map(one => one.text ?? '').join('\n')
  const labels = async () => (await ui.findAll({ type: 'Button' })).map(one => String(one.props.label))
  const svgs = async () => (surface === 'desktop' ? ui.findAll({ type: 'Svg' }) : [])

  return { ...ui, words, labels, svgs, press: (key: string) => ui.press({ key }), unmount: () => ui.unmount() }
}

for (const surface of SURFACES) {
  test(`${surface}: the band says how full, how far, and opens the pane`, async ($, on) => {
    const it = world(on)
    await start($)
    const band = await draw($, 'AbovePrompt', surface)
    const words = await band.words()
    expect(words).toContain('13% full')
    expect(words).toContain('313k to auto-compact')
    expect(words).toContain('54k / 400k')
    await band.press('context-open')
    expect([...it.panes]).toEqual(['context'])
    await band.unmount()
  })

  test(`${surface}: the band keeps fill and headroom when narrow, and its words when collapsed`, async ($, on) => {
    world(on).now = total(331_000, { percentage: 83 })
    await start($)
    const narrow = await draw($, 'AbovePrompt', surface, { bodyColumns: 50 })
    const words = await narrow.words()
    expect(words).toContain('83% full')
    expect(words).toContain('36k to auto-compact · nearly full')
    expect(words).not.toContain('331k / 400k')
    await narrow.unmount()
    const collapsed = await draw($, 'AbovePrompt', surface, { isCollapsed: true })
    expect(await collapsed.words()).toBe('Context · 83% full · 36k to auto-compact · nearly full')
    await collapsed.unmount()
  })

  test(`${surface}: before the first reply there is no percent anywhere`, async ($, on) => {
    world(on).now = START
    await start($)
    const band = await draw($, 'AbovePrompt', surface)
    const pane = await draw($, 'Pane', surface)
    const words = (await band.words()) + (await pane.words())
    expect(words).toContain('window known after the first reply')
    expect(words).not.toContain('%')
    expect(words).not.toContain('auto-compact')
    await band.unmount()
    await pane.unmount()
  })

  test(`${surface}: the pane lists the groups and opens one to its parts`, async ($, on) => {
    world(on)
    await start($)
    const pane = await draw($, 'Pane', surface)
    expect((await pane.labels()).slice(0, 5)).toEqual(['System prompt ▸', 'Tools ▸', 'Memory files ▸', 'Skills & agents ▸', 'Messages ▸'])
    expect(await pane.words()).not.toContain('server-')
    await pane.press('toggle:tools')
    await pane.press('toggle:messages')
    await settle()
    const words = await pane.words()
    expect(words).toContain('(MCP)')
    expect(words).toContain('Tool calls and results, estimated')
    expect(words).toContain('The rest is text and attachments.')
    expect(words).toContain('Loads on demand, not in the window: 80k')
    expect(words).toContain('full 1M window')
    expect(words).toContain('Estimated on this machine')
    await pane.unmount()
  })
}

for (const surface of SURFACES) {
  test(`${surface}: the band title carries the state's colour, as the cache and usage rows do`, async ($, on) => {
    const it = world(on)

    for (const [tokens, tint] of [[54_000, 'green'], [290_000, 'yellow'], [350_000, 'red']] as const) {
      it.now = total(tokens)
      await start($)
      await settle()
      const band = await draw($, 'AbovePrompt', surface)
      const title = (await band.findAll({ type: 'Text' })).find(one => one.text === ' CONTEXT')
      expect(title?.props.color).toBe(tint)
      expect(title?.props.bold).toBe(true)
      await band.unmount()
    }
  })
}

test('the title mark follows the fill, in a picture and in a character', async () => {
  expect([0, 0.02, 0.38, 0.5, 0.8, 1, 1.2].map(gaugeChar)).toEqual(['○', '◔', '◑', '◑', '◕', '●', '●'])
  expect(gaugeSvg(0.25, '#fff')).toContain('A5 5 0 0 1 13 8Z')
  expect(gaugeSvg(0.75, '#fff')).toContain('A5 5 0 1 1 3 8Z')
  expect(gaugeSvg(1.2, '#fff')).toContain('r="5"')
})

test('desktop: bars and the turn chart are pictures with words behind them', async ($, on) => {
  const it = world(on)
  await start($)
  await turn($)
  it.now = total(60_000)
  await turn($)
  const pane = await draw($, 'Pane', 'desktop')
  const alts = (await pane.svgs()).map(one => String(one.props.alt))
  expect(alts.some(alt => alt.startsWith('Context · 13% full'))).toBe(true)
  expect(alts.some(alt => alt.startsWith('Fill at the end of the last 2 turns'))).toBe(true)
  expect(alts.every(alt => alt !== '')).toBe(true)
  await pane.unmount()
})

test('Recount asks the API once, names its method, and gives way when the total moves', async ($, on) => {
  const it = world(on)
  await start($)
  const pane = await draw($, 'Pane', 'desktop')
  const g = gate()
  it.hold = { method: 'full', until: g.until }
  await pane.press('recount')
  await settle()
  expect(await pane.labels()).toContain('Counting…')
  await pane.press('recount')
  g.open()
  await settle()
  expect(it.asked.filter(method => method === 'full').length).toBe(1)
  expect(await pane.words()).toContain('Counted with the token-count API where possible')
  await turn($)
  expect(reading(it).snap?.method).toBe('full')
  it.now = total(60_000)
  await turn($)
  expect(reading(it).snap?.method).toBe('summary')
  await pane.unmount()
})

test('a failed recount says so, and the next good read clears it', async ($, on) => {
  const it = world(on)
  await start($)
  const pane = await draw($, 'Pane', 'desktop')
  it.fails = true
  await pane.press('recount')
  await settle()
  expect(await pane.words()).toContain('Recount failed.')
  expect(await pane.labels()).toContain('Recount')
  it.fails = false
  await turn($)
  expect(await pane.words()).not.toContain('Recount failed.')
  await pane.unmount()
})

test('a recount begun before a compaction never lands, and the button is free again', async ($, on) => {
  const it = world(on)
  await start($)
  const pane = await draw($, 'Pane', 'desktop')
  const g = gate()
  it.hold = { method: 'full', until: g.until }
  await pane.press('recount')
  await settle()
  await compact($)
  it.now = total(20_000, { apiUsage: null })
  await it.clock.advance(300)
  g.open()
  await settle()
  expect(reading(it).snap).toMatchObject({ total: 20_000, method: 'summary' })
  expect(await pane.labels()).toContain('Recount')
  await pane.unmount()
})

test('/ctx toggles the pane and prints nothing else; other commands cause a read', async ($, on) => {
  const it = world(on)
  await start($)
  expect(await $.command.run({ command: 'ctx', args: '' } as never)).toEqual({ text: 'Context pane opened.' })
  await settle()
  expect(await $.command.run({ command: 'ctx', args: '' } as never)).toEqual({ text: 'Context pane closed.' })
  const before = it.asked.length
  await $.command.run({ command: 'model', args: '' } as never)
  await settle()
  expect(it.asked.length).toBe(before + 1)
})

test('no answer while the conversation is being replaced still reads as waiting, until the last look', async ($, on) => {
  const it = world(on)
  await start($)
  await compact($)
  it.now = undefined
  await it.clock.advance(300)
  await settle()
  expect(reading(it).phase).toBe('waiting')
  await it.clock.advance(1_700)
  await settle()
  expect(reading(it).phase).toBe('failed')
})

test('replaced twice before a read, the first conversation is still refused', async ($, on) => {
  const it = world(on)
  await start($)
  await compact($)
  await $.session.end({ reason: 'clear', sessionId: 's' } as never)
  await it.clock.advance(2_000)
  await settle()
  expect(reading(it).phase).toBe('waiting')
  it.now = total(21_000, { apiUsage: null })
  await turn($)
  expect(reading(it)).toMatchObject({ phase: 'ready', snap: { total: 21_000 } })
})

test('a recount whose first write fails can be pressed again', async ($, on) => {
  const it = world(on)
  await start($)
  const pane = await draw($, 'Pane', 'desktop')
  it.isStateBroken = true
  await pane.press('recount')
  await settle()
  it.isStateBroken = false
  await pane.press('recount')
  await settle()
  expect(it.asked.filter(method => method === 'full').length).toBe(1)
  await pane.unmount()
})
