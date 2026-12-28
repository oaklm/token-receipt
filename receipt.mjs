#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { claudeFolders, codexFolders, readClaude, readCodex, receiptLines, receiptOf, receiptSvg } from './lib.mjs'

const help = `Prints a receipt for the tokens Claude Code and Codex used on this computer.

  token-receipt               the last 30 days
  token-receipt --days 7      another number of days
  token-receipt --svg me.svg  also save it as a picture
  token-receipt --json        the figures as JSON

It reads the logs on your disk and sends nothing anywhere.`

function options() {
  const { values } = parseArgs({
    options: {
      days: { type: 'string', default: '30' },
      svg: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const days = Number(values.days)
  if (!(days > 0 && days <= 3650)) throw Error('--days needs a number from 1 to 3650.')
  return { ...values, days }
}

try {
  const { days, svg, json, help: asked } = options()
  if (asked) console.log(help)
  else {
    const prices = JSON.parse(await readFile(new URL('./prices.json', import.meta.url), 'utf8'))
    const until = Date.now()
    const since = until - days * 86_400_000
    if (process.stderr.isTTY) console.error('Reading the logs. This can take a few seconds.')
    const answers = [...(await readClaude(claudeFolders(), since)), ...(await readCodex(codexFolders(), since))]
    const receipt = receiptOf(answers, prices)
    if (json) console.log(JSON.stringify({ since: new Date(since).toISOString(), until: new Date(until).toISOString(), ...receipt }, null, 2))
    else if (!receipt.total)
      console.log(
        receipt.unknown.length
          ? `Found only models without a known price: ${receipt.unknown.map(({ id }) => id).join(', ')}.`
          : `No use of Claude Code or Codex found in the last ${days} days.`,
      )
    else {
      const lines = receiptLines(receipt, { since, until, checked: prices.checked })
      console.log('\n' + lines.join('\n') + '\n')
      if (svg) {
        await writeFile(svg, receiptSvg(lines), { flag: 'wx' })
        console.log(`Saved ${svg}`)
      }
    }
  }
} catch (error) {
  console.error(error.code === 'EEXIST' ? 'That file exists already. Choose another name for --svg.' : error.message)
  process.exitCode = 1
}
