---
marp: true
theme: default
size: 16:9
paginate: true
style: |
  section { background: #fff9ee; color: #242c24; font-family: Aptos, Arial, sans-serif; font-size: 29px; padding: 66px 86px; }
  h1 { color: #304834; font-size: 52px; margin-bottom: 0.35em; }
  h2 { color: #9c3e25; font-size: 58px; margin: 0.3em 0; }
  a { color: #51664e; }
  table { font-size: 25px; }
  th, td { padding: 0.28em 0.45em; }
  section > p:last-of-type { font-size: 21px; }
---

![w:185](web/assets/locotos-wordmark.png)

# A beef quote arrives before lunch

Silpanchería El Valle pays **56 Bs/kg**, up from 48 Bs/kg. Menu prices stay fixed.

## 16.48 Bs less per rush

Contribution drops from **286.73 to 270.25 Bs** on the same 504 Bs of sales.

Refilling to minimum costs **70.16 Bs**. Repeating the same orders takes **108.72 Bs** of purchases.

[Organizer’s scenario](CONTEXT.md#live-scenario) · [Costs and quantities](IMPACT.md#what-happened-in-the-official-scenario)

---

# One order feeds four views

One laptop runs the app and its local database. Cashier, kitchen, bar, and manager connect over the restaurant LAN.

- **Cashier** accepts the order and deducts stock in one transaction.
- **Kitchen and bar** ready their own tickets. Cashier sees when both are ready.
- **Manager** reviews the purchase proposed for the next rush.

| Plan input | Calculation | Decision |
| --- | --- | --- |
| Form fields or model-interpreted request | Engine calculates quantities, cost, and feasibility | Manager approves. Stock changes at receipt. |

[Local setup and storage](README.md#run-locally) · [Purchase safeguards](RESPONSIBLE_AI.md#accuracy-and-human-oversight)

---

# Three ways to plan the same purchase

| Method | Official batch after lunch | Evidence |
| --- | --- | --- |
| Refill to minimum | 70.16 Bs. Short 560 g beef and 1 kg oranges. | Scenario calculation |
| Purchase form | 108.72 Bs. At 80 Bs, short 28.72 Bs. | HTTP integration test |
| Purchase assistant | Matches form. At 110 Bs, 1.28 Bs remains. | Simulated model in HTTP test |
| Live model and staff | Accuracy, latency, tokens, and operator time | Pending |

AI interprets requests and drafts quotes. The engine computes stock and money. A single budget edit may be faster in the form.

[Evaluation evidence](RESPONSIBLE_AI.md#evidence) · [Golden cases](evals/cases/golden.json)

---

# Weekly exposure and operating cost

## 82.40–164.80 Bs/week

Assumes **5–10 comparable rushes per week** at 2.06 kg beef per rush, an 8 Bs/kg increase, and fixed menu prices.

- **0 Bs hosting** with an existing laptop and LAN. Back up the database daily.
- **Cloud AI** at 5–10 calls/day and 26 days/month (assumed). Monthly cost is 130–260 times cost per call. Live token counts are pending.
- **Adoption.** The owner starts with the form, then adds AI. The kitchen lead measures new portions and the owner approves recipe updates.

[Impact assumptions and costs](IMPACT.md#what-it-takes-to-run)

---

# Human approval and offline operation

- **Data.** Demo supplier messages and evaluation prompts are synthetic. Cloud requests send the task text and relevant catalog context. The purchase calculator keeps stock balances and costs local.
- **Checks.** The server validates model fields and grounded clarification values. The manager reviews quotes and approves proposals. Physical receipt adds stock.
- **Offline.** Orders, tickets, manual quotes and the purchase form run over the local network. A configured Ollama model can handle purchase requests on the laptop.
- **Language.** The app offers Spanish and English. The 24 evaluation cases cover both languages.

[Provider data disclosure](RESPONSIBLE_AI.md#data-and-provider-access) · [AI use declaration](AI_DECLARATION.md)
