# context-map

A Claude Code mod that shows how full the session's context window is, what
fills it, and how far off auto-compaction is. It uses the same figures as
`/context`.

One row above the prompt:

    ◔ CONTEXT ████▏░░░░░░░░░░░░░░░▒▒ 13% full · 313k to auto-compact · 54k / 400k  Details

`Details`, or `/ctx`, opens the **Context** pane: the window as one bar, five
colour groups that open to their parts (tools, memory files, skills, agents,
messages), the fill at the end of each turn, and the pace.

## Reading it

| You see | Meaning |
| --- | --- |
| `13% full` | Tokens in the window over the window Claude Code compacts in, as `/context` prints it |
| title in green, yellow or red | Room to spare, `filling up`, or `nearly full`; its mark fills with the window |
| `313k to auto-compact` | Room before auto-compaction, rounded down |
| `filling up`, `nearly full` | 75% and 90% of the way to auto-compaction (to the window's end when auto-compact is off) |
| hatched end of the bar | The reserve auto-compaction keeps; the line is where it fires |
| `~` before a figure | No reply in this window yet (right after a compaction), so the total is an estimate |
| `~46k tokens · window known after the first reply` | A new session: the window's size can still change, so there is no percent |
| `reading…` | The conversation was just compacted or cleared; the old figures are gone |
| `last read failed` | The figures are from the read before |

**Why the status line can differ.** It divides by the model's full window, which
can be larger than the one Claude Code compacts in. In a measured session it
read 5% of 1M where `/context` read 13% of 400k. The pane says so when they differ.

**Estimates.** The total follows the last reply's own token count. The parts are
estimated on this machine. **Recount** asks the token-count API instead, where it
can; the note under the table names the method on screen. Messages lists tool
calls and results only, because the engine's figures for the rest do not add up
to the Messages row.

**Pace.** `about 12 turns left at this pace` is the room left over the mean growth
of the last eight turns, flat ones included, since the last compaction. It needs
three turns of growth data.

## What it does not do

It only reads. It adds no tools or prompt text, makes no model call, and never
compacts. `Recount` is the only thing that sends a request, and only when pressed.

## Files

- `hooks/model.ts`: the engine's breakdown to one snapshot, and every word shown
- `hooks/draw.ts`: the bars and the turn chart
- `hooks/register.tsx`: events, state, the row, the pane and `/ctx`
- `tests/`: run with `claude plugin test <this folder>`; the fixture is a recorded session with its names replaced
