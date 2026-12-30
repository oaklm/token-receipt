# token-receipt

Prints a receipt for the tokens that Claude Code and Codex used on your computer: what they cost at API prices, and what the same tokens cost with other models.

```bash
npx @oaklm/receipt
```

<img src="https://raw.githubusercontent.com/oaklm/token-receipt/main/example.svg" alt="A receipt for 628 million tokens: $225.03 at API prices, $8.35 with DeepSeek Flash 4.1 Cyber" width="420">

*The numbers in this picture are made up. Yours come from your own logs.*

This tool is by [OakLM](https://oaklm.com). We sell the models in the second list, so it shows our prices beside those of the makers.

## Your logs stay on your computer

It opens no network connection. It reads the log files that Claude Code and Codex already keep on your disk and uses only the model name, the time and the token counts. It has no dependencies, and you can read all of it in [`receipt.mjs`](https://github.com/oaklm/token-receipt/blob/main/receipt.mjs) and [`lib.mjs`](https://github.com/oaklm/token-receipt/blob/main/lib.mjs).

## Options

| Option | What it does |
| --- | --- |
| `--days 7` | Another number of days. The default is 30. |
| `--svg me.svg` | Also saves the receipt as a picture. It never overwrites a file. |
| `--json` | Prints the figures as JSON. |

You need Node.js 20 or newer. If you use `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, it looks there.

## How it counts

- Each answer counts once, also when the log repeats it. Sub-agents count too.
- New input, cache writes, cached input and output each have their own price. Long requests cost more on the models where the maker says so, and so do one-hour cache writes and Claude's fast mode.
- With another model, a cache write counts as plain new input. DeepSeek Flash 4.1 Cyber adds about 2,000 input tokens of its own to each request, and the receipt counts them.
- DeepSeek's own prices are the off-peak ones. It sells no Cyber version, so that line has no maker's price.
- A model without a known price is named and left out of the sum.

All prices are in [`prices.json`](https://github.com/oaklm/token-receipt/blob/main/prices.json), with their sources and the date of the last check.

## What it does not tell you

- **What you paid.** With a subscription you pay a fixed price. The receipt shows what the same tokens cost through the API.
- **Whether another model does the job.** It can need more tokens for the same work and answer worse. Try it on small tasks first.
- **Use from long ago.** Claude Code deletes logs after 30 days unless you change `cleanupPeriodDays`.

## Try one of these models

[How to use Claude Code, Codex and OpenCode with DeepSeek](https://github.com/oaklm/claude-code-deepseek) shows the setup. To count your own hours or tokens, use the [calculator](https://oaklm.com/calculator).

Found a wrong price? Open an issue. Please don't post your logs or an API key.

*Not affiliated with Anthropic, OpenAI, DeepSeek or Z.ai.*
