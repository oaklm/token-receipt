// Every figure here is worked out by hand from prices.json. The logs are made up.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'
import { claudeFolders, codexFolders, plainName, readClaude, readCodex, receiptLines, receiptOf, receiptSvg, width } from '../lib.mjs'

const prices = JSON.parse(await readFile(new URL('../prices.json', import.meta.url), 'utf8'))
const home = await mkdtemp(join(tmpdir(), 'token-receipt-'))
after(() => rm(home, { recursive: true, force: true }))
const now = Date.now()
const day = 86_400_000
const since = now - 30 * day
const at = (ago) => new Date(now - ago * day).toISOString()
const save = async (path, rows) => {
  const file = join(home, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n') + '\n')
}
const answer = (id, model, usage, ago = 1, more = {}) => ({ type: 'assistant', requestId: 'req_' + id, timestamp: at(ago), message: { id: 'msg_' + id, model, content: [{ type: 'text', text: 'never read' }], usage }, ...more })

await save('.claude/projects/a/one.jsonl', [
  { type: 'user', timestamp: at(1), message: { content: 'What does "usage" mean?' } },
  // One answer in two lines, the second one with the final count.
  answer(1, 'claude-opus-5-6', { input_tokens: 1000, cache_creation_input_tokens: 30_000, cache_read_input_tokens: 900_000, output_tokens: 5, cache_creation: { ephemeral_1h_input_tokens: 10_000, ephemeral_5m_input_tokens: 20_000 } }),
  answer(1, 'claude-opus-5-6', { input_tokens: 1000, cache_creation_input_tokens: 30_000, cache_read_input_tokens: 900_000, output_tokens: 2000, cache_creation: { ephemeral_1h_input_tokens: 10_000, ephemeral_5m_input_tokens: 20_000 } }),
  answer(2, 'claude-opus-5-6', { input_tokens: 100_000, output_tokens: 1000, speed: 'fast' }),
  answer(3, '<synthetic>', { input_tokens: 5, output_tokens: 5 }),
  answer(4, 'claude-opus-5-6', { input_tokens: 9_000_000, output_tokens: 9 }, 40),
  '{"type":"assistant","message":{"usage"',
])
// A sub-agent's file lies deeper, and an old name carries a date.
await save('.claude/projects/a/one/subagents/two.jsonl', [
  answer(5, 'claude-haiku-4-5-20251001', { input_tokens: 1_000_000, output_tokens: 100_000 }),
  answer(6, 'claude-haiku-5-5', { input_tokens: 50_000, cache_read_input_tokens: 60_000, output_tokens: 1000 }),
  answer(7, 'my-own-model', { input_tokens: 700, output_tokens: 300 }),
])
const counted = (total, last) => ({ type: 'event_msg', timestamp: at(1), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total }, last_token_usage: last } } })
await save('.codex/sessions/2026/12/three.jsonl', [
  { type: 'turn_context', timestamp: at(1), payload: { model: 'gpt-6.2-sol' } },
  { type: 'event_msg', timestamp: at(1), payload: { type: 'token_count', info: null } },
  counted(201_000, { input_tokens: 200_000, cached_input_tokens: 150_000, output_tokens: 1000 }),
  // The same count again with other news.
  counted(201_000, { input_tokens: 200_000, cached_input_tokens: 150_000, output_tokens: 1000 }),
  // Longer than 272,000 tokens costs more there.
  counted(502_000, { input_tokens: 300_000, cached_input_tokens: 250_000, output_tokens: 1000 }),
])
const env = {}
const answers = [...(await readClaude(claudeFolders(env, home), since)), ...(await readCodex(codexFolders(env, home), since))]
const receipt = receiptOf(answers, prices)
const near = (got, wanted) => assert.ok(Math.abs(got - wanted) < 1e-9, `${got} is not ${wanted}`)

test('each answer counts once, and only the chosen days', () => {
  assert.equal(answers.length, 7)
  assert.deepEqual(receipt.tokens, { input: 1000 + 100_000 + 1_000_000 + 50_000 + 50_000 + 50_000, write: 30_000, cached: 900_000 + 60_000 + 150_000 + 250_000, output: 2000 + 1000 + 100_000 + 1000 + 1000 + 1000 })
  assert.deepEqual(receipt.unknown, [{ id: 'my-own-model', tokens: 1000 }])
})

test('the costs follow the price lists', () => {
  const by = Object.fromEntries(receipt.used.map(({ name, usd }) => [name, usd]))
  // 1,000 × 4 + 20,000 × 5 + 10,000 × 8 + 900,000 × 0.2 + 2,000 × 20 = 404,000 and, twice as fast, 2 × (100,000 × 4 + 1,000 × 20).
  near(by['Claude Opus 5.6'], 0.404 + 0.84)
  near(by['Claude Haiku 4.5'], 1 + 0.5)
  // 110,000 tokens are more than 100,000: 50,000 × 0.5 + 60,000 × 0.05 + 1,000 × 2.5.
  near(by['Claude Haiku 5.5'], 0.025 + 0.003 + 0.0025)
  // 50,000 × 2 + 150,000 × 0.1 + 1,000 × 10, then 50,000 × 4 + 250,000 × 0.2 + 1,000 × 15.
  near(by['GPT-6.2 Sol'], 0.125 + 0.265)
  near(receipt.usd, 1.244 + 1.5 + 0.0305 + 0.39)
  // New input with the cache writes is 1,281,000, cached 1,360,000 and output 106,000.
  const flash = receipt.others.find(({ name }) => name === 'DeepSeek V4.1 Flash 1214')
  near(flash.maker, 1.281 * 0.15 + 1.36 * 0.003 + 0.106 * 0.6)
  near(flash.oaklm, 1.281 * 0.018 + 1.36 * 0.0015 + 0.106 * 0.09)
  // A model can add input of its own. 2,000 tokens for each of the six requests make 1,293,000 new ones.
  const [more] = receiptOf(answers, { ...prices, others: [{ name: 'Synthetic', adds: 2000, oaklm: { input: 0.12, cached: 0.0029, output: 0.3 } }] }).others
  assert.equal(more.maker, undefined)
  near(more.oaklm, 1.293 * 0.12 + 1.36 * 0.0029 + 0.106 * 0.3)
})

test('names with a date, a provider or a window mean the same model', () => {
  assert.equal(plainName('claude-opus-4-5-20251101'), 'claude-opus-4-5')
  assert.equal(plainName('anthropic/claude-opus-5-6[1m]'), 'claude-opus-5-6')
  assert.equal(plainName('gpt-6.2-sol'), 'gpt-6.2-sol')
})

test('the paper keeps its width, and the picture is safe text', () => {
  const lines = receiptLines({ ...receipt, unknown: [{ id: 'a-<b>&-very-long-name-of-a-model-that-never-ends-here', tokens: 5 }] }, { since, until: now, checked: prices.checked })
  assert.ok(lines.every((line) => line.length <= width), lines.join('\n'))
  assert.ok(lines.some((line) => /AT API PRICES +\$3\.16$/.test(line)), lines.join('\n'))
  const svg = receiptSvg(lines)
  assert.ok(svg.startsWith('<svg') && svg.includes('a-&lt;b&gt;&amp;') && !svg.includes('<b>'))
  // Every line starts at the same place, so its spaces have to stay.
  assert.ok(svg.includes('>Output\u00a0\u00a0'))
})

test('the folders follow the settings of both tools', () => {
  assert.deepEqual(claudeFolders({ CLAUDE_CONFIG_DIR: '/x, /y' }, '/h'), ['/x/projects', '/y/projects'])
  assert.deepEqual(claudeFolders({}, '/h'), ['/h/.claude/projects', '/h/.config/claude/projects'])
  assert.deepEqual(codexFolders({ CODEX_HOME: '/z' }, '/h'), ['/z/sessions', '/z/archived_sessions'])
})

test('the command prints, saves once and says when there is nothing', async () => {
  const run = (args, more = {}) =>
    promisify(execFile)(process.execPath, [new URL('../receipt.mjs', import.meta.url).pathname, ...args], { env: { PATH: process.env.PATH, HOME: home, ...more } }).catch((error) => error)
  const picture = join(home, 'me.svg')
  const first = await run(['--svg', picture])
  assert.match(first.stdout, /TOKEN RECEIPT[\s\S]+THE SAME TOKENS WITH[\s\S]+Saved /)
  assert.match(await readFile(picture, 'utf8'), /^<svg/)
  assert.match((await run(['--svg', picture])).stderr, /exists already/)
  assert.equal(JSON.parse((await run(['--json'])).stdout).total, receipt.total)
  assert.match((await run([], { HOME: join(home, 'nobody') })).stdout, /No use of Claude Code or Codex found in the last 30 days/)
  assert.match((await run(['--days', 'x'])).stderr, /--days needs a number/)
  assert.match((await run(['--what'])).stderr, /Unknown option/)
})

test('it never opens a connection', async () => {
  for (const file of ['receipt.mjs', 'lib.mjs']) assert.doesNotMatch(await readFile(new URL('../' + file, import.meta.url), 'utf8'), /node:(net|http|https|tls|dgram|dns)|fetch\(|WebSocket|child_process/)
})
