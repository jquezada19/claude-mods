import { expect, test } from 'claude-code/testing'

import { barSvg, cellsOf, chartSvg, segmentsOf } from '../hooks/draw'
import { addSamples, bandText, fmtRoom, fmtShare, fmtTokens, memoryLabel, roomText, snapshotOf, stateWord, turnsLeft, windowNote } from '../hooks/model'
import type { Sample, Snapshot } from '../types'
import { FULL, START, SUMMARY } from './fixture'

const MODEL = 1_000_000
const snap = (over: Partial<typeof SUMMARY> = {}): Snapshot => snapshotOf({ ...SUMMARY, ...over }, MODEL, 'summary')
const at = (total: number, over: Partial<Snapshot> = {}): Snapshot => ({ ...snap(), total, ...over })
const sumOf = (s: Snapshot) => s.groups.reduce((n, g) => n + g.tokens, 0)

test('the headline is the engine total, window and percent, and the groups add up to it', () => {
  const s = snap()
  expect([s.total, s.window, s.percent, s.threshold]).toEqual([53_678, 400_000, 13, 367_000])
  expect(sumOf(s)).toBe(53_678)
  expect(s.total + s.free + s.buffer).toBe(s.window)
  expect(sumOf(snapshotOf(FULL, MODEL, 'full'))).toBe(53_678)
})

test('deferred rows stay out of every group, and only loaded MCP tools are itemized', () => {
  const s = snap()
  expect(s.deferred).toBe(53_378 + 26_231)
  expect(s.groups.find(g => g.id === 'tools')?.detail?.rows.map(r => r.tokens)).toEqual([641])
})

test('a used row with no id or an unknown one lands in Other, as does an untold remainder', () => {
  const categories = SUMMARY.categories.map(c => (c.id === 'skills' ? { ...c, id: undefined } : c.id === 'messages' ? { ...c, id: 'new_kind' as never } : c))
  const s = snap({ categories })
  expect(s.groups.find(g => g.id === 'other')?.tokens).toBe(8_993 + 10_923)
  expect(sumOf(s)).toBe(s.total)
  expect(sumOf(snap({ totalTokens: 60_000 }))).toBe(60_000)
})

test('an absent list is null, an empty one is not', () => {
  const s = snap({ messageBreakdown: undefined })
  expect(s.groups.find(g => g.id === 'messages')?.detail).toBe(null)
  expect(snap({ memoryFiles: [] }).groups.find(g => g.id === 'memory')?.detail).toEqual({ rows: [], moreCount: 0, moreTokens: 0 })
})

test('memory paths shorten to two parts here and to the name where the pane may be stored elsewhere', () => {
  expect(memoryLabel('/home/dev/app/CLAUDE.md', false)).toBe('app/CLAUDE.md')
  expect(memoryLabel('/home/dev/app/CLAUDE.md', true)).toBe('CLAUDE.md')
  expect(memoryLabel('/home/dev/app/CLAUDE.md', undefined)).toBe('CLAUDE.md')
})

test('figures', () => {
  expect([0, 812, 3_758, 4_000, 9_960, 53_678, 999_499, 999_500, 1_000_000, 1_240_000].map(fmtTokens)).toEqual(['0', '812', '3.8k', '4k', '10k', '54k', '999k', '1M', '1M', '1.2M'])
  expect([36_999, 999_999, 999.9].map(fmtRoom)).toEqual(['36k', '999k', '999'])
  expect([fmtShare(0, 100), fmtShare(1, 10_000), fmtShare(331, 400)]).toEqual(['0%', '<0.1%', '82.8%'])
})

test('room and state words at each edge', () => {
  const words = (s: Snapshot) => [roomText(s), stateWord(s)]
  expect(words(at(53_678))).toEqual(['313k to auto-compact', ''])
  expect(words(at(275_250))).toEqual(['91k to auto-compact', 'filling up'])
  expect(words(at(331_000))).toEqual(['36k to auto-compact', 'nearly full'])
  expect(words(at(367_000))).toEqual(['auto-compact due', ''])
  expect(words(at(412_000))).toEqual(['over by 12k', ''])
  const off = { threshold: null, isAutoCompact: false }
  expect(words(at(331_000, off))).toEqual(['69k to the limit', 'filling up'])
  expect(words(at(400_000, off))).toEqual(['at the limit', ''])
  expect(snap({ isAutoCompactEnabled: false }).threshold).toBe(null)
})

test('the band in words, for each phase', () => {
  const s = snap()
  expect(bandText({ phase: 'ready', snap: s }, true)).toBe('Context · 13% full · 313k to auto-compact')
  expect(bandText({ phase: 'stale', snap: s }, true)).toBe('Context · last read failed · 13% full · 313k to auto-compact')
  expect(bandText({ phase: 'waiting', snap: null }, true)).toBe('Context · reading…')
  expect(bandText({ phase: 'failed', snap: null }, true)).toBe('Context · could not be read')
  expect(bandText({ phase: 'ready', snap: { ...s, isBeforeResponse: true } }, true)).toBe('Context · ~13% full · 313k to auto-compact')
  expect(bandText({ phase: 'ready', snap: snapshotOf(START, MODEL, 'summary') }, false)).toBe('Context · ~46k tokens · window known after the first reply')
})

test('the status line note shows only when the two windows differ', () => {
  expect(windowNote(snap())).toContain('full 1M window')
  expect(windowNote(at(1, { modelWindow: 400_000 }))).toBe(null)
})

const run = (totals: number[], resetAt = -1): Sample[] => totals.map((total, i) => ({ total, window: 400_000, target: 367_000, isReset: i === resetAt }))

test('the pace counts flat turns, and only this window', () => {
  expect(turnsLeft(run([100_000, 110_000, 120_000, 130_000]), at(130_000))).toBe(23)
  expect(turnsLeft(run([100_000, 100_000, 100_000, 130_000]), at(130_000))).toBe(23)
  expect(turnsLeft(run([110_000, 120_000, 130_000]), at(130_000))).toBe(null)
  expect(turnsLeft(run([100_000, 100_000, 100_000, 100_000]), at(100_000))).toBe(null)
  expect(turnsLeft(run([100_000, 200_000, 300_000, 50_000, 60_000], 3), at(60_000))).toBe(null)
  expect(turnsLeft(run([300_000, 50_000, 60_000, 70_000, 80_000], 1), at(80_000))).toBe(28)
  expect(turnsLeft(run([100_000, 110_000, 120_000, 130_000]), at(130_000, { threshold: 300_000 }))).toBe(null)
  expect(turnsLeft(run([340_000, 350_000, 360_000, 370_000]), at(370_000))).toBe(null)
  expect(turnsLeft(run([1_000, 1_001, 1_002, 1_003]), at(1_003))).toBe(null)
})

test('samples: one per turn, sixty kept, the reset on the first', () => {
  expect(addSamples([], snap(), 2, true).map(s => s.isReset)).toEqual([true, false])
  expect(addSamples(run(Array.from({ length: 60 }, () => 1)), snap(), 1, false).length).toBe(60)
})

test('the drawn bar is as full as the figure says, at any width', () => {
  for (const width of [96, 200, 344, 800]) {
    for (const total of [4_000, 53_678, 331_000, 400_000, 480_000]) {
      const s = at(total)
      const segments = segmentsOf(s, width)
      const used = segments.reduce((n, g) => n + g.w, 0)
      expect(Math.abs(used - Math.min(1, total / 400_000) * width) < 0.001).toBe(true)
      expect(segments.every(g => g.w > 0)).toBe(true)
    }
  }
})

test('cells sum to the width and show the true share', () => {
  for (const width of [24, 41, 60]) {
    for (const total of [1_000, 53_678, 331_000, 399_000, 480_000]) {
      const c = cellsOf(at(total), width)
      const used = c.runs.reduce((n, r) => n + r.count, 0)
      expect(used + c.free + c.reserve).toBe(width)
      expect(c.free >= 0 && c.reserve >= 0).toBe(true)
      expect(used).toBe(Math.min(width, Math.max(1, Math.round((total / 400_000) * width))))
    }
  }
})

test('the threshold line and the reserve are drawn only where they mean something', () => {
  expect(barSvg(snap(), 300, 24)).toContain('class="th"')
  expect(barSvg(at(1_000, { threshold: null, buffer: 0 }), 300, 24)).not.toContain('class="th"')
  expect(barSvg(at(480_000), 300, 24)).not.toContain('class="th"')
  expect(barSvg(at(480_000), 300, 24)).not.toContain('url(#hatch)"/>')
  expect(/NaN|Infinity|width="-/.test(barSvg(at(0, { window: 0 }), 300, 24) + chartSvg(run([1, 2]), 1, 400_000, 300))).toBe(false)
})

test('every group keeps two pixels wherever the used part can hold them', () => {
  for (const width of [96, 120, 280]) {
    for (const total of [20_000, 40_000, 53_678, 331_000]) {
      const segments = segmentsOf(at(total), width)
      const used = (total / 400_000) * width
      expect(used < segments.length * 2 || segments.every(g => g.w >= 1.999)).toBe(true)
    }
  }
})

test('a window of zero draws no broken geometry', () => {
  const chart = chartSvg(run([0, 0]).map(sample => ({ ...sample, window: 0 })), 0, 0, 300)
  expect(/NaN|Infinity/.test(chart + barSvg(at(0, { window: 0, threshold: 0 }), 300, 24))).toBe(false)
})
