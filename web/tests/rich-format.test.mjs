import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanFormat, looksLikeMarkdown, markdownToRich, plainToRich, sliceRich, toHtml, toPlain } from '../lib/rich/format.ts'
import { keepPhrases, transferFormat } from '../lib/rich/transfer.ts'

const show = (r) => (r.format?.spans ?? []).map((s) => [r.text.slice(s.start, s.end), s.kind])
/** The spans of `md` on the rewrite `out`, as [phrase, kind] pairs. */
const moved = (md, out) => {
  const r = markdownToRich(md)
  const t = transferFormat(r.text, r.format, out)
  return { spans: show({ text: out, format: t.format }), lines: t.format?.lines ?? [], lost: t.lost }
}

test('Markdown becomes text plus format', () => {
  const r = markdownToRich('# Title\n\nSome **bold *both* text** and [a link](https://x.co/a).\n\n- one\n  - two\n3. three\n> said')
  assert.equal(r.text, 'Title\n\nSome bold both text and a link.\n\none\ntwo\nthree\nsaid')
  assert.deepEqual(show(r), [['bold both text', 'bold'], ['both', 'italic'], ['a link', 'link']])
  assert.deepEqual(r.format.lines.map((l) => [l.line, l.kind, l.level, l.num]), [[0, 'h1', undefined, undefined], [4, 'ul', 0, undefined], [5, 'ul', 1, undefined], [6, 'ol', 0, 3], [7, 'quote', undefined, undefined]])
})

test('ordinary text is not read as Markdown', () => {
  for (const t of ['2 * 3 * 4 is 24 and snake_case_name stays', 'Rated 5* by 3* hotels', '- a single dash line\nthen text', 'I am #1 here']) {
    assert.equal(looksLikeMarkdown(t), false, t)
    assert.deepEqual(plainToRich(t), { text: t })
  }
  assert.equal(looksLikeMarkdown('- one\n- two'), true)
})

test('a stored format is checked: bad links, offsets and kinds go, spans stop at line breaks', () => {
  const f = cleanFormat('ab cd\nef', { lines: [{ line: 9, kind: 'h1' }, { line: 1, kind: 'evil' }, { line: 1, kind: 'ol', num: 'x' }], spans: [{ start: 3, end: 99, kind: 'bold' }, { start: 0, end: 2, kind: 'link', href: 'javascript:alert(1)' }, { start: 2, end: 1, kind: 'bold' }] })
  assert.deepEqual(f, { lines: [{ line: 1, kind: 'ol', level: 0, num: 1 }], spans: [{ start: 3, end: 5, kind: 'bold' }, { start: 6, end: 8, kind: 'bold' }] })
  assert.equal(cleanFormat('ab', { lines: [], spans: [] }), undefined)
  assert.equal(cleanFormat('ab', 'nonsense'), undefined)
})

test('copy gives clean HTML and plain text with list marks', () => {
  const r = markdownToRich('## Why\n\nA **b** <c>\nsecond line\n\n- one\n  - deep\n- two\n\n1. x\n2. y')
  assert.equal(toHtml(r), '<h2>Why</h2><p>A <strong>b</strong> &lt;c&gt;<br>second line</p><ul><li>one<ul><li>deep</li></ul></li><li>two</li></ul><ol><li>x</li><li>y</li></ol>')
  assert.equal(toPlain(r), 'Why\n\nA b <c>\nsecond line\n\n- one\n   - deep\n- two\n\n1. x\n2. y')
  assert.equal(toHtml({ text: 'plain & simple' }), 'plain &amp; simple')
})

test('a slice keeps its own part of the format', () => {
  const r = markdownToRich('- one **two** three\n- four')
  const part = sliceRich(r, 4, 9)
  assert.deepEqual([part.text, part.format.lines, show(part)], ['two t', [], [['two', 'bold']]])
  assert.equal(sliceRich(r, 0, r.text.length).format.lines.length, 2)
})

test('the format moves to a rewrite: same words, other case, labels, whole lines, whole sentences', () => {
  assert.deepEqual(moved('We need **new buses** now, and *fast*.', 'Now we really need new buses, and FAST.').spans, [['new buses', 'bold'], ['FAST', 'italic']])
  assert.deepEqual(moved('- **Fast routes:** buses skip the traffic downtown', 'Quick trips: a bus gets past the cars').spans, [['Quick trips:', 'bold']])
  assert.deepEqual(moved('**All of this is bold**', 'Every word here is strong').spans, [['Every word here is strong', 'bold']])
  assert.deepEqual(moved('The plan is ready. **It costs a lot of money.** We vote soon.', "The plan's done. That is expensive. The vote is soon.").spans, [['That is expensive.', 'bold']])
})

test('a reworded phrase is found between its neighbours', () => {
  assert.deepEqual(moved('The council wants **a much larger budget** for buses this year', 'The council wants way more money for buses this year').spans, [['way more money', 'bold']])
})

test('a phrase with one reworded end keeps its whole range', () => {
  assert.deepEqual(moved('Buses are an **important part of city life** because they move people', 'Buses are an big part of city life since they move people').spans, [['big part of city life', 'bold']])
})

test('a phrase that has no place is reported, not guessed', () => {
  const r = moved('Our tool helps teams write **quarterly compliance paperwork** in half the usual time every week', 'Teams finish sooner. That is the whole pitch, and it works for nearly everyone who tries it')
  assert.deepEqual([r.spans, r.lost], [[], ['quarterly compliance paperwork']])
})

test('a word inside another word is not the phrase', () => {
  assert.deepEqual(moved('The **art** of it matters', 'We start with the art of it').spans, [['art', 'bold']])
})

test('headings and lists stay on their lines, also when the rewrite has other lines', () => {
  const md = '# Why buses matter\n\nThe council approved the budget.\n\n- cheaper tickets for students\n- cleaner air near schools'
  assert.deepEqual(moved(md, 'Why buses count\n\nThe council passed the budget.\n\ncheap tickets for students\nclean air by schools').lines.map((l) => [l.line, l.kind]), [[0, 'h1'], [4, 'ul'], [5, 'ul']])
  assert.deepEqual(moved(md, 'The council passed the budget.\n\ncheaper tickets for students\ncleaner air near schools').lines.map((l) => [l.line, l.kind]), [[2, 'ul'], [3, 'ul']])
})

test('emoji before a phrase do not move it', () => {
  assert.deepEqual(moved('🚍🚍 The **new line** opens', '🚍🚍 Our new line opens today').spans, [['new line', 'bold']])
})

test('only short phrases inside a longer line are kept word for word', () => {
  const r = markdownToRich('**Whole line**\n\nWe need **new buses**, [the plan](https://x.co) and **one very long bold sentence that goes on for many more words than eight**.')
  assert.deepEqual(keepPhrases(r.text, r.format), ['new buses', 'the plan'])
})
