# locotOS

locotOS is a local restaurant operations prototype for Silpanchería El Valle in the Cochabamba 2026 Hackathon. When beef prices rise during lunch service, the cashier needs an accurate total, the kitchen and bar need separate tickets, and the manager needs to know whether the restaurant can afford to serve the same orders again.

Work is tracked by priority and milestone in [the hackathon tracker](https://github.com/ResniDev/locotOS/issues/11).

## Run locally

Install Node.js 24 or later, then run from the repository root.

```sh
npm run setup
npm run demo
```

Open the printed LAN address on each device, with the devices on the same network as the server. Use `http://localhost:3000` on the server laptop.

| View | Route | Demo-only PIN |
|---|---|---|
| Cashier | `/cashier` | 1001 |
| Kitchen | `/kitchen` | 1002 |
| Bar | `/bar` | 1003 |
| Manager | `/manager` | 1004 |
| Evaluation | `/evidence` | — |

Sales and stock persist in `data/locotos.sqlite`. To start another rehearsal from the opening snapshot, stop the server and run `npm run demo:reset -- --yes`. The reset rebuilds every table, so run it after pulling a schema change. To verify the build, run `npm run typecheck`, `npm test`, and `npm run build`. Each API endpoint has a request and response example in `shared/examples/api/`, checked against the schemas in `shared/contract.ts`. After changing a response, run `npm run examples` and commit the result; `npm test` fails while they differ.

## Assistant configuration

Without a model, the manual purchase and quote forms are available. Set `ANTHROPIC_API_KEY` in the server environment to enable Claude. Set `ANTHROPIC_MODEL` to override the configured model. The purchase assistant can also use a running Ollama instance at `127.0.0.1:11434`. Set `AI_PROVIDERS=claude,ollama` for cloud followed by local fallback, and `OLLAMA_MODEL` to select an installed model. The default local model is `qwen2.5:7b-instruct`.

The following supplier message is synthetic and can be pasted into quote capture for the demo.

> Buenas tardes, le aviso que desde hoy el kilo de filete para silpancho está a 56 Bs. Saludos, Frigorífico del Valle

Run the [golden set](evals/cases/golden.json) with `npm run eval -- --provider=ollama --model=qwen2.5:7b-instruct`. For Claude, use `--provider=claude` and supply the model's published `--input-per-million`, `--output-per-million`, `--pricing-source`, and `--pricing-date`. Results are written to `evals/results/`. Provider measurements and human timing depend on the demo environment. [AI use declaration](AI_DECLARATION.md) · [Responsible AI](RESPONSIBLE_AI.md)

## Project documents

| Document | What you can find there |
|---|---|
| [Challenge context](CONTEXT.md) | The organizer's live scenario, expected balances, margins, and submission requirements |
| [Seed and scenario conventions](DATA_NOTES.md) | Data-pack discrepancies, opening stock rules, and expected balances for all 13 supplies |
| [Features](FEATURES.md) | The planned MVP and the checks that define success |
| [Design ideas](IDEAS.md) | Astra discussion notes, scope decisions, and experiments worth revisiting |
| [Best practices](BEST_PRACTICES.md) | Order integrity, local operation, AI evaluation, and demo rehearsal |
| [Agent instructions](AGENTS.md) | How to choose a source, edit the right file, and verify a change |
