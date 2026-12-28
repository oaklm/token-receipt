// Reads the token counts that Claude Code and Codex keep on this computer and works out what they cost.
// It opens no network connection and reads nothing but model names, times and counts from the logs.
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0)

export function claudeFolders(env = process.env, home = homedir()) {
  const roots = env.CLAUDE_CONFIG_DIR
    ? env.CLAUDE_CONFIG_DIR.split(',').map((one) => one.trim()).filter(Boolean)
    : [join(home, '.claude'), join(env.XDG_CONFIG_HOME || join(home, '.config'), 'claude')]
  return roots.map((root) => join(root, 'projects'))
}
export function codexFolders(env = process.env, home = homedir()) {
  const root = env.CODEX_HOME || join(home, '.codex')
  return [join(root, 'sessions'), join(root, 'archived_sessions')]
}

// Log files that changed since then. A folder that does not exist has none.
export async function logFiles(folder, since) {
  const found = []
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) found.push(...(await logFiles(path, since)))
    else if (entry.isFile() && entry.name.endsWith('.jsonl') && (await stat(path).catch(() => null))?.mtimeMs >= since) found.push(path)
  }
  return found
}

async function* rows(path, words) {
  const lines = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      if (!words.some((word) => line.includes(word))) continue
      try {
        yield JSON.parse(line)
      } catch {
        // A line that is still being written.
      }
    }
  } catch {
    // A file that went away meanwhile.
  }
}

// Claude Code writes one line for each part of an answer and repeats the count, so each answer counts once.
export async function readClaude(folders, since) {
  const answers = new Map()
  for (const folder of folders)
    for (const path of await logFiles(folder, since))
      for await (const row of rows(path, ['"usage"'])) {
        const { message } = row
        const usage = message?.usage
        const time = Date.parse(row.timestamp)
        if (row.type !== 'assistant' || !usage || !message.model || message.model === '<synthetic>' || !(time >= since)) continue
        const written = count(usage.cache_creation_input_tokens)
        const hour = Math.min(written, count(usage.cache_creation?.ephemeral_1h_input_tokens))
        const answer = {
          model: message.model,
          input: count(usage.input_tokens),
          write: written - hour,
          writeHour: hour,
          cached: count(usage.cache_read_input_tokens),
          output: count(usage.output_tokens),
          fast: usage.speed === 'fast',
        }
        const key = message.id ? `${message.id} ${row.requestId ?? ''}` : (row.uuid ?? `${path} ${time}`)
        if (!(answers.get(key)?.output > answer.output)) answers.set(key, answer)
      }
  return [...answers.values()]
}

// Codex writes the count of the last request again with other news, and a resumed session can repeat old lines.
export async function readCodex(folders, since) {
  const answers = new Map()
  for (const folder of folders)
    for (const path of await logFiles(folder, since)) {
      let model
      let before
      for await (const { type, timestamp, payload } of rows(path, ['"turn_context"', '"token_count"'])) {
        if (type === 'turn_context') model = payload?.model ?? model
        const usage = payload?.type === 'token_count' ? payload.info?.last_token_usage : undefined
        if (!usage) continue
        const total = payload.info.total_token_usage?.total_tokens
        const again = total !== undefined && total === before
        before = total
        if (again || !model || !(Date.parse(timestamp) >= since)) continue
        const all = count(usage.input_tokens)
        const cached = Math.min(all, count(usage.cached_input_tokens))
        const write = Math.min(all - cached, count(usage.cache_write_input_tokens))
        answers.set(`${timestamp} ${total} ${all}`, {
          model,
          input: all - cached - write,
          write,
          writeHour: 0,
          cached,
          output: count(usage.output_tokens),
          fast: false,
        })
      }
    }
  return [...answers.values()]
}

// `claude-opus-4-5-20251101` and `claude-opus-5-6[1m]` cost the same as the plain name.
export const plainName = (model) => model.replace(/^.*\//, '').replace(/\[.*\]$/, '').replace(/-20\d{6}$/, '')

const costOf = (answer, price) => {
  const prompt = answer.input + answer.write + answer.writeHour + answer.cached
  const rate = price.over && prompt > price.over ? { ...price, ...price.long } : price
  const usd =
    answer.input * rate.input +
    answer.write * (rate.write ?? rate.input) +
    answer.writeHour * (rate.writeHour ?? rate.write ?? rate.input) +
    answer.cached * rate.cached +
    answer.output * rate.output
  return (usd / 1e6) * (answer.fast && price.fast ? price.fast : 1)
}

export function receiptOf(answers, prices) {
  const tokens = { input: 0, write: 0, cached: 0, output: 0 }
  const models = new Map()
  const unknown = new Map()
  for (const answer of answers) {
    const id = plainName(answer.model)
    const price = prices.used[id]
    const all = answer.input + answer.write + answer.writeHour + answer.cached + answer.output
    if (!price) {
      unknown.set(id, (unknown.get(id) ?? 0) + all)
      continue
    }
    tokens.input += answer.input
    tokens.write += answer.write + answer.writeHour
    tokens.cached += answer.cached
    tokens.output += answer.output
    const model = models.get(id) ?? { name: price.name, answers: 0, tokens: 0, usd: 0 }
    model.answers++
    model.tokens += all
    model.usd += costOf(answer, price)
    models.set(id, model)
  }
  const used = [...models.values()].filter((one) => one.tokens > 0).sort((a, b) => b.usd - a.usd)
  const requests = used.reduce((sum, { answers }) => sum + answers, 0)
  // Elsewhere a cache write is plain new input. `adds` is the input that a model adds to every request by itself.
  const same = (rate, adds = 0) =>
    rate && ((tokens.input + tokens.write + adds * requests) * rate.input + tokens.cached * rate.cached + tokens.output * rate.output) / 1e6
  return {
    tokens,
    total: tokens.input + tokens.write + tokens.cached + tokens.output,
    used,
    requests,
    usd: used.reduce((sum, { usd }) => sum + usd, 0),
    others: prices.others.map(({ name, adds, maker, oaklm }) => ({ name, maker: same(maker), who: maker?.who, oaklm: same(oaklm, adds) })),
    unknown: [...unknown].filter(([, all]) => all > 0).map(([id, all]) => ({ id, tokens: all })).sort((a, b) => b.tokens - a.tokens),
  }
}

export const width = 46
const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 })
export const money = (usd) => '$' + usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const row = (left, right) => {
  const room = width - right.length - 1
  const name = left.length > room ? left.slice(0, room - 1) + '…' : left
  return name + ' '.repeat(width - name.length - right.length) + right
}
const columns = (name, maker, oaklm) => name.padEnd(26) + maker.padStart(10) + oaklm.padStart(10)
const center = (text) => ' '.repeat(Math.max(0, Math.floor((width - text.length) / 2))) + text
const rule = '-'.repeat(width)
function wrap(text) {
  const lines = ['']
  for (const word of text.split(' '))
    if (lines.at(-1) && lines.at(-1).length + word.length + 1 > width) lines.push(word)
    else lines[lines.length - 1] += (lines.at(-1) && ' ') + word
  return lines
}
const day = (time) => new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

export function receiptLines({ tokens, total, used, usd, others, unknown }, { since, until, checked }) {
  const kinds = [
    ['New input', tokens.input],
    ['Cache writes', tokens.write],
    ['Cached input', tokens.cached],
    ['Output', tokens.output],
  ]
  return [
    center('TOKEN RECEIPT'),
    center(`${day(since)} to ${day(until)}`),
    rule,
    ...kinds.filter(([, all]) => all).map(([name, all]) => row(name, short.format(all))),
    row('Tokens', short.format(total)),
    rule,
    ...used.map((one) => row(one.name, money(one.usd))),
    row('AT API PRICES', money(usd)),
    rule,
    columns('THE SAME TOKENS WITH', 'maker', 'OakLM'),
    ...others.map(({ name, maker, oaklm }) => columns(name, maker === undefined ? '-' : money(maker), money(oaklm))),
    rule,
    ...unknown.slice(0, 3).map(({ id, tokens: all }) => row(`Not counted: ${id}`, short.format(all))),
    ...(unknown.length ? [rule] : []),
    ...wrap(
      `Prices per token, checked ${day(Date.parse(checked + 'T12:00:00'))}. A subscription costs something else. Another model can need more tokens for the same work and can answer worse. OakLM made this tool and sells the models in the second list.`,
    ),
    '',
    center('github.com/oaklm/token-receipt'),
  ]
}

// Many viewers join plain spaces, which would move the columns.
const escaped = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll(' ', '\u00a0')
// The same receipt as a picture to share.
export function receiptSvg(lines) {
  const [size, step, side, top] = [15, 22, 28, 40]
  const w = Math.ceil(width * size * 0.602 + side * 2)
  const h = top * 2 + lines.length * step
  const teeth = 14
  const edge = (y, tooth) => Array.from({ length: teeth * 2 + 1 }, (_, i) => `${((w / (teeth * 2)) * i).toFixed(1)},${i % 2 ? y + tooth : y}`)
  const shape = [...edge(8, -8), ...edge(h - 8, 8).reverse()].join(' ')
  const text = lines
    .map((line, i) => (line ? `<text x="${side}" y="${top + 6 + i * step}"${/^[A-Z ]{8,}/.test(line.trim()) ? ' font-weight="700"' : ''}>${escaped(line)}</text>` : ''))
    .join('\n')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Token receipt">
<polygon points="${shape}" fill="#f4f1e6"/>
<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="${size}" fill="#1c241d">
${text}
</g>
</svg>
`
}
