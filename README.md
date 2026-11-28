# locotOS

locotOS is a local restaurant operations prototype for Silpanchería El Valle in the Cochabamba 2026 Hackathon. When beef prices rise during lunch service, the cashier needs an accurate total, the kitchen and bar need separate tickets, and the manager needs to know whether the restaurant can afford to serve the same orders again.

Work is tracked by priority and milestone in [the hackathon tracker](https://github.com/ResniDev/locotOS/issues/11).

## Run locally

Install Node.js 24 or later, then run from the repository root.

```sh
npm run setup
npm run demo
```

Connect each device to the server's network and scan its role's QR code from the demo terminal or the manager's **Conectar dispositivos** section. You can also open the URL under the QR code. Use `http://localhost:3000` on the server laptop. If the server advertises the wrong interface, set `LOCOTOS_LAN_IP` to the server's IPv4 address on the demo network before running `npm run demo`.

| View | Route | Demo-only PIN |
|---|---|---|
| Cashier | `/cashier` | 1001 |
| Kitchen | `/kitchen` | 1002 |
| Bar | `/bar` | 1003 |
| Manager | `/manager` | 1004 |
| Evaluation | `/evidence` | — |

Sales and stock persist in `data/locotos.sqlite`. To start another rehearsal from the opening snapshot, stop the server and run `npm run demo:reset -- --yes`. The reset rebuilds every table, so run it after pulling a schema change. To verify the build, run `npm run typecheck`, `npm test`, and `npm run build`. The [API examples](shared/examples/api/) are checked against the schemas in `shared/contract.ts`. When an example response changes, regenerate it with `npm run examples`.

Use the [rehearsal runbook](REHEARSAL.md) to reset to a later checkpoint and verify the scenario across devices.

## Postgres storage

Use the local Postgres demo on a laptop that needs to work without internet. The first start applies the migrations and opening seed to `data/postgres`. Subsequent starts reuse that directory. Existing SQLite data stays in its separate database.

```sh
npm run setup -- --postgres
npm run demo:postgres
```

To reset the local Postgres demo, stop it and run `npm run demo:reset -- --yes --postgres --checkpoint=opening`. Any of the rehearsal checkpoints can be used. Set `LOCOTOS_POSTGRES_DIR` to select another local Postgres directory.

For a Supabase project, apply the [migrations](supabase/migrations/) in order and load the [opening seed](supabase/seed.sql) with the migration owner. The [Supabase CLI configuration](supabase/config.toml) includes the seed and keeps the application schema outside the Data API. Provision a dedicated login that inherits `locotos_server` and has no superuser, RLS bypass, schema ownership, or administrative grants. Pass its direct or session-pooler connection URI to the server as `LOCOTOS_DATABASE_URL` and run `npm run demo`. Hosted connections verify TLS. The runtime checks the role and seed on startup, and the demo reset command refuses remote URLs.

Application tables live in the private `locotos` schema with row-level security. The API uses the server-only Postgres login and checks each operator's demo session. Quote photos are processed on request. Sales, movements, proposals, physical receipts, supplier sent marks, and AI run metrics are persisted in the database.

## AWS deployment

Every push to `main` that passes CI is deployed by the [Deploy workflow](.github/workflows/deploy.yml). It builds the [Dockerfile](Dockerfile), pushes the image to ECR tagged with the commit SHA, and updates the `locotos-service` stack, which runs the server as one ECS Express Mode task in `us-east-1`. The repository's **Environments → production** panel lists each deploy with its commit and URL.

The server runs as a single task because live updates fan out from an in-process listener set. Its database is the hosted Supabase project, reached through `LOCOTOS_DATABASE_URL`. The [foundation stack](deploy/aws/foundation.yml) owns the ECR repository, the ECS roles, and the GitHub role. That role can only be assumed from `main`. The stack also creates two Secrets Manager secrets, `locotos/database-url` and `locotos/openai-api-key`, whose values are set in the AWS console. Use the Supabase session-pooler URI, because Fargate tasks reach the internet over IPv4 and the direct connection host is IPv6-only. Update the foundation with `aws cloudformation deploy --stack-name locotos-foundation --template-file deploy/aws/foundation.yml --capabilities CAPABILITY_NAMED_IAM --parameter-overrides GitHubOidcProviderArn=<provider ARN>`.

## Assistant configuration

Without a model, the manual purchase and quote forms are available. Set `OPENAI_API_KEY` in the server environment to enable OpenAI. The default model is `gpt-4.1-mini`; set `OPENAI_MODEL` to override it. The purchase assistant can also use a running Ollama instance at `127.0.0.1:11434`. Set `AI_PROVIDERS=openai,ollama` for cloud followed by local fallback, and `OLLAMA_MODEL` to select an installed model. The default local model is `qwen2.5:7b-instruct`.

The following supplier message is synthetic and can be pasted into quote capture for the demo.

> Buenas tardes, le aviso que desde hoy el kilo de filete para silpancho está a 56 Bs. Saludos, Frigorífico del Valle

Run the [golden set](evals/cases/golden.json) with `npm run eval -- --provider=ollama --model=qwen2.5:7b-instruct`. For OpenAI, use `--provider=openai` and supply the model's published `--input-per-million`, `--output-per-million`, `--pricing-source`, and `--pricing-date`. Results are written to `evals/results/`. Provider measurements and human timing depend on the demo environment. [AI use declaration](AI_DECLARATION.md) · [Responsible AI](RESPONSIBLE_AI.md)

## Project documents

| Document | What you can find there |
|---|---|
| [Challenge context](CONTEXT.md) | The organizer's live scenario, expected balances, margins, and submission requirements |
| [Seed and scenario conventions](DATA_NOTES.md) | Data-pack discrepancies, opening stock rules, and expected balances for all 13 supplies |
| [Features](FEATURES.md) | The planned MVP and the checks that define success |
| [Design ideas](IDEAS.md) | Astra discussion notes, scope decisions, and experiments worth revisiting |
| [Best practices](BEST_PRACTICES.md) | Order integrity, local operation, AI evaluation, and demo rehearsal |
| [Demo script](DEMO_SCRIPT.md) | Timed narration, failure fallbacks, and the submission checklist |
| [Impact](IMPACT.md) | Scenario figures, viability assumptions, and questions for the pitch |
| [Agent instructions](AGENTS.md) | How to choose a source, edit the right file, and verify a change |
