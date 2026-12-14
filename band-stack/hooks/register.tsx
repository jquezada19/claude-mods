import type { Register } from 'claude-code'

// The desktop app splits the band into one part per mod, with a divider and a
// double gap between them, only while the stack is a column Box with no other
// prop. Each row is asked of the engine by itself and placed in one Box with a
// gap of its own, so the app draws the band as a single part.
// Undocumented: if the app changes that test, the dividers come back and nothing
// else breaks.
export const register: Register = on => {
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    const { rows, hasSurvey, isCollapsed } = e.props

    if (e.surface !== 'desktop' || hasSurvey || isCollapsed || rows.length < 2) {
      return next(e)
    }

    const { Box } = $.ui.resolve(e)
    const drawn = await Promise.all(rows.map(row => next({ ...e, props: { ...e.props, rows: [row] } })))

    return (
      <Box flexDirection="column" gap="sm">
        {drawn}
      </Box>
    )
  })
}
