# Responsible AI

## Data and provider access

The seed comes from the organizer's [data pack](CONTEXT.md#sources-and-assumptions). The evaluation prompts are synthetic. Keep real customer information out of demo messages and images. The cloud API key is read by the server from its environment.

The purchase assistant sends recent user messages, confirmed request fields, product IDs and names, recent live order references and lines, historical order numbers, and the current date. The server keeps stock on hand, supplier costs, and calculator results local. Quote capture sends the provided message or photo and the supplier and supply names and IDs. Applying a draft stores its original text or the selected transcription in the quote history.

## Accuracy and human oversight

Structured model output is validated against the request schema and catalog. The purchase calculator owns all stock quantities, money, and feasibility. Model-written clarification figures must match numeric tokens in recent messages or the server substitutes a fixed question. The server labels the selected provider and transfers confirmed fields to the manual purchase form when generation fails.

A manager selects and reviews a draft quote. For an unfamiliar unit, the manager enters the verified equivalent in a supported unit. A manager separately approves a plan and records receipt. The AI tools have no corresponding write actions.

## Evidence

The [golden set](evals/cases/golden.json) covers Spanish and English purchase interpretation and quote capture. Integration tests exercise calculator parity, grounding, fallback, and approval against the same scenario.

On 2026-11-28, warmed Ollama `qwen2.5:3b` passed five targeted purchase cases through local HTTP using disposable SQLite data. P-01 and P-03 both matched the manual form at 108.72 Bs, with a 28.72 Bs shortfall at an 80 Bs budget. P-04 and P-16 asked about the missing stock minimum policy and showed both costs in the request language. P-02 kept the batch and policy, raised the budget to 110 Bs, and matched the form with 1.28 Bs left. Stock stayed unchanged. Individual turns took about 6–14 seconds on the test laptop. The full golden-set run, cloud comparison, and timed operator trials are pending.

A local Chrome check also completed the two-turn manager flow in both languages. The assistant clarified the minimum policy first, then returned a feasible 108.72 Bs purchase with 1.28 Bs left. The four assistant turns took 6.6–9.5 seconds each.

| Exercise | Traditional rule | Form | Assistant |
|---|---|---|---|
| P-01, repeat the official batch | Pending | Pending | Pending |
| P-02, raise the budget | Pending | Pending | Pending |
| P-10, plan 50 specials | Pending | Pending | Pending |

Both team members record seconds to the correct answer and the errors they made. Start each exercise from the scene after the official orders and the updated beef quote.
