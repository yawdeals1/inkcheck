import assert from 'node:assert/strict'
import test from 'node:test'
import { INSTRUCTIONS, TOOLS, argumentProblem } from '../lib/mcp/tools.ts'
import { MAX_ROUNDS, MAX_SWEEPS, advance, describeHumanize, skip, startHumanize } from '../lib/mcp/humanize-plan.ts'

const tool = (name) => TOOLS.find((t) => t.name === name)

test('only save_scan changes something the person keeps, and no tool deletes', () => {
  assert.deepEqual(TOOLS.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), ['save_scan'])
  assert.ok(TOOLS.every((t) => !t.annotations.destructiveHint))
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length)
  assert.match(INSTRUCTIONS.slice(0, 512), /get_result/) // all that ChatGPT reads
})

test('arguments are checked against the schema', () => {
  assert.equal(argumentProblem(tool('detect_ai'), { text: 'hello' }), null)
  assert.match(argumentProblem(tool('detect_ai'), {}), /text is required/)
  assert.match(argumentProblem(tool('detect_ai'), { text: '  ' }), /empty/)
  assert.match(argumentProblem(tool('detect_ai'), { text: 5 }), /string/)
  assert.match(argumentProblem(tool('detect_ai'), { text: 'x'.repeat(60_001) }), /60,000/)
  assert.match(argumentProblem(tool('detect_ai'), { text: 'x', user_id: 'y' }), /Unknown argument user_id/)
  assert.match(argumentProblem(tool('proofread'), { text: 'x', focus: 'rhyme' }), /one of/)
  assert.match(argumentProblem(tool('get_result'), { job_id: '../x' }), /id from an earlier/)
  assert.match(argumentProblem(tool('list_scans'), { limit: 0 }), /whole number/)
  assert.equal(argumentProblem(tool('list_scans'), {}), null)
})

test('humanizer: styles, sweeps while they help, review, scan; stops at human', () => {
  let s = startHumanize('original')
  s = advance(s, { text: 'a', changed: true, ai_probability: 0.9 })
  assert.equal(s.step, 'sweep')
  s = advance(s, { text: 'b', changed: true, ai_probability: 0.5, target: 0.1 })
  assert.deepEqual([s.step, s.sweep], ['sweep', 2])
  s = advance(s, { text: 'b', changed: false, ai_probability: 0.5, target: 0.1 })
  assert.equal(s.step, 'review')
  assert.equal(describeHumanize(s).text, 'b')
  assert.match(describeHumanize(s).notes[0], /not been checked/)
  s = advance(s, { text: 'c', changed: true, lost: ['a number'], points: [{ point: 'p' }], points_total: 3, points_kept: 2 })
  assert.equal(s.step, 'scan')
  s = advance(s, { text: 'c', class: 'human', ai_probability: 0.05 })
  assert.equal(s.done, true)
  const out = describeHumanize(s)
  assert.deepEqual([out.text, out.scan.class, out.points_kept], ['c', 'human', '2 of 3'])
  assert.deepEqual(out.possible_meaning_changes, ['a number'])
})

test('humanizer: ends after the last round with the lowest-scoring version, and never loops for ever', () => {
  let s = startHumanize('original')
  let steps = 0
  while (!s.done) {
    assert.ok(++steps < 100)
    if (s.step === 'scan') s = advance(s, { text: s.text, class: 'ai', ai_probability: s.round === 2 ? 0.6 : 0.9 })
    else s = advance(s, { text: `r${s.round}`, changed: true, ai_probability: 0.9, lost: [] })
  }
  assert.equal(steps, 1 + MAX_ROUNDS * (MAX_SWEEPS + 2))
  assert.equal(describeHumanize(s).text, 'r2')
  assert.match(describeHumanize(s).notes.at(-1), /does not say human/)
})

test('humanizer: a step that keeps failing is skipped, but not the scan', () => {
  let s = startHumanize('original')
  const seen = []
  while (s) { seen.push(s.step); s = skip(s) }
  assert.deepEqual(seen, ['styles', 'sweep', 'review', 'scan'])
})
