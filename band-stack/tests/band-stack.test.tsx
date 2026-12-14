import { expect, test } from 'claude-code/testing'

const row = (plugin: string, text: string) => ({ plugin, tree: { type: 'Text', props: {}, children: [text] } })

// Stands for the engine: a plain column of the rows it was passed.
const drawn = async ($: any, on: any, surface: string, rows: unknown[]) => {
  on('ui.render', ($: any, e: any) => {
    const { Box, Text } = $.ui.resolve(e)

    return <Box flexDirection="column">{e.props.rows.map((r: any) => <Text>{r.tree.children[0]}</Text>)}</Box>
  })
  const ui = await $.ui.mount({
    plugin: 'band-stack',
    component: 'AbovePromptList',
    requestId: 'above-prompt',
    surface,
    props: {
      rows,
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 12,
      bodyColumns: 100,
      scroll: { offset: 0, bodyRows: 12 },
      view: {},
    },
  })
  const box = await ui.find({ type: 'Box' })
  const first = await ui.find({ type: 'Text', text: /one/ })
  const second = await ui.find({ type: 'Text', text: /two/ })
  await ui.unmount()

  return { gap: box?.props.gap, first: first?.text, second: second?.text }
}

const BOTH = [row('a', 'one'), row('b', 'two')]

test('two rows on the desktop share one box with a gap', async ($, on) => {
  expect(await drawn($, on, 'desktop', BOTH)).toEqual({ gap: 'sm', first: 'one', second: 'two' })
})

test('the terminal keeps the engine stack', async ($, on) => {
  expect(await drawn($, on, 'terminal', BOTH)).toEqual({ gap: undefined, first: 'one', second: 'two' })
})

test('a single row is left alone', async ($, on) => {
  expect((await drawn($, on, 'desktop', [row('a', 'one')])).gap).toBe(undefined)
})
