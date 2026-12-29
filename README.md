# n8n AI Ticket Triage (Claude)

An n8n workflow that reads incoming support tickets, has Claude classify each one and draft a reply, and routes it: confident, routine tickets go to the team with a ready-to-send draft, while anything risky goes to a person. It is built to fail safe: when anything goes wrong, the ticket lands in front of a person instead of being dropped or answered badly.

```
Webhook ──► Build Claude request ──► Claude API ──► Parse & route ──► Respond (JSON)
                                                                         │
                                                                       Route
                                                              ┌──────────┴──────────┐
                                                     auto_reply                human_review
                                                  Slack: draft ready       Slack: needs human
```

## What it does

For every ticket Claude returns a **schema-validated JSON** object:

| Field | Values |
|---|---|
| `category` | billing · technical · account · sales · other |
| `priority` | low · medium · high · urgent |
| `sentiment` | positive · neutral · negative |
| `language` | es · en · it · pt · other |
| `summary` | one line for the team |
| `suggested_reply` | draft in the customer's language |
| `needs_human` | true for refunds, legal, security, churn threats, uncertainty |
| `confidence` | 0–1 |

**Routing rules** (in [`src/parse-response.js`](src/parse-response.js)):

- **human_review**: the model sets `needs_human`, the priority is `urgent`, or confidence is below 0.6.
- **human_review** as a safe fallback: API errors, refusals, cut-off responses, invalid JSON or schema violations.
- **auto_reply**: everything else. The draft is posted to Slack for one-click sending.

## Design decisions

- **Structured outputs, not "please reply in JSON".** The request uses `output_config.format` with a strict JSON Schema, so the response always parses. A second validation layer in code still checks enums and ranges, because an automation should never trust input it didn't check.
- **Prompt-injection hardening.** Ticket text is untrusted. It is wrapped in `<ticket>` tags, the system prompt tells the model to treat it as data only, and the builder escapes any `<ticket>`/`</ticket>` a customer types, so a ticket can't close the wrapper early.
- **Human in the loop by default.** The workflow drafts replies but never sends them to customers by itself.
- **Resilience.** The HTTP node retries 3 times. Errors continue down the normal path, so the parser can turn them into a "needs human" alert instead of a silent failure. Server-side refusal fallbacks are on (`fallbacks: "default"`).
- **Cost-aware.** Triage is classification, so it runs at `effort: "low"`.
- **Code you can test.** The logic of both n8n Code nodes lives in [`src/`](src/) and is unit-tested with `node:test`. [`scripts/build-workflow.mjs`](scripts/build-workflow.mjs) injects it into the workflow JSON, and CI fails if the exported workflow drifts from the tested source. The tests also run each generated Code node in a sandbox the way n8n does (`$json`, `$('Node').item`).

## Verified on n8n

The exported workflow was imported, published and run on **n8n 2.50.11**. It received webhook tickets, called the Claude API and responded. With an invalid key it routed each ticket to `human_review` with the reason `API error: 401 authentication_error: invalid x-api-key`, which is the fail-safe path working as designed.

## Setup

1. **Import:** in n8n, *Workflows → Import from file* → [`workflow/ticket-triage.json`](workflow/ticket-triage.json).
2. **Claude credential:** create an *HTTP Header Auth* credential named `Anthropic API key (x-api-key)` with header name `x-api-key` and your key as the value ([console.anthropic.com](https://console.anthropic.com)). Select it on the *Claude: triage ticket* node.
3. **Slack:** replace the placeholder URL on both Slack nodes with your [incoming webhook](https://api.slack.com/messaging/webhooks) URL (or swap them for email, Teams, Zendesk, HubSpot…).
4. **Activate** the workflow, then send the sample tickets:

```bash
./scripts/send-samples.sh http://localhost:5678/webhook/ticket-triage
```

Any helpdesk that can call a webhook (Zendesk triggers, Freshdesk automations, a contact form, Gmail via another n8n flow) can feed it. Send JSON shaped like `{ "id", "subject", "body", "customer_email", "plan" }`.

## Development

```bash
npm test          # 28 tests: request builder, parser/routing, generated workflow
npm run build     # regenerate workflow/ticket-triage.json after editing src/
npm run check     # fail if the workflow JSON is stale (used in CI)
```

No dependencies: Node ≥ 20 only.

## Ideas to extend

- Write the triage back to the helpdesk (tags, priority, internal note).
- Add a retrieval step with your docs or FAQ so drafts cite real answers.
- Log every decision to a sheet or database and track auto-reply acceptance rate.

## Use it as an agent skill

The same triage logic is packaged as an agent skill in [`agent-skill/`](agent-skill/): a `SKILL.md` plus a small Node checker, so Claude Code, Codex, Cursor or any agent that reads `SKILL.md` can triage a batch of tickets without n8n.

- Classifies each ticket (category, priority, sentiment, language), writes a summary and drafts a reply in the customer's language.
- Sends refunds, legal, security, urgent and low-confidence tickets to a person; it never sends anything to a customer.
- `scripts/route.mjs` checks every result against [`references/triage-schema.json`](agent-skill/references/triage-schema.json) and applies the routing rules (Node 18+, no network).

To install it, copy the folder into your agent's skills directory, for example `~/.claude/skills/support-ticket-triage/` for Claude Code. It is also listed on [Agensi](https://www.agensi.io/creators/christian-cusato).

## License

MIT
