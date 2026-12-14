// Checks the generated n8n workflow: structure, wiring, and that each Code
// node's jsCode actually runs the way n8n runs it ($json, $('Node').item).
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const wf = require("../workflow/ticket-triage.json");

const byName = Object.fromEntries(wf.nodes.map((n) => [n.name, n]));

function runCodeNode(name, $json, nodeOutputs = {}) {
  const code = byName[name].parameters.jsCode;
  const sandbox = { $json, $: (node) => ({ item: { json: nodeOutputs[node] } }) };
  // n8n wraps Code-node source in an async function; do the same.
  return vm.runInNewContext(`(async () => {\n${code}\n})()`, sandbox);
}

test("every connection points at an existing node", () => {
  for (const [from, { main }] of Object.entries(wf.connections)) {
    assert.ok(byName[from], `unknown source ${from}`);
    for (const output of main) for (const c of output) assert.ok(byName[c.node], `unknown target ${c.node}`);
  }
});

test("node names are unique", () => {
  assert.equal(new Set(wf.nodes.map((n) => n.name)).size, wf.nodes.length);
});

test("Claude call sends the required headers and never inlines a key", () => {
  const http = byName["Claude: triage ticket"];
  const headers = Object.fromEntries(http.parameters.headerParameters.parameters.map((h) => [h.name, h.value]));
  assert.equal(headers["anthropic-version"], "2026-10-21");
  assert.equal(headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  assert.equal(http.parameters.genericAuthType, "httpHeaderAuth");
  assert.doesNotMatch(JSON.stringify(wf), /sk-ant-/);
});

test("Build node runs in an n8n-like sandbox", async () => {
  const out = await runCodeNode("Build Claude request", {
    body: { id: "T-1", subject: "Factura duplicada", body: "Me cobraron dos veces." },
  });
  assert.equal(out.json.ticket.id, "T-1");
  assert.equal(out.json.request.model, "claude-opus-5-5");
});

test("Parse node runs in an n8n-like sandbox and reads the ticket from the Build node", async () => {
  const apiResponse = {
    stop_reason: "end_turn",
    content: [
      {
        type: "text",
        text: JSON.stringify({
          category: "billing",
          priority: "high",
          sentiment: "negative",
          language: "es",
          summary: "Customer was charged twice.",
          suggested_reply: "Hola, lamentamos el cobro duplicado...",
          needs_human: true,
          confidence: 0.95,
        }),
      },
    ],
  };
  const out = await runCodeNode("Parse & route", apiResponse, {
    "Build Claude request": { ticket: { id: "T-1", subject: "Factura duplicada" } },
  });
  assert.equal(out.json.route, "human_review");
  assert.equal(out.json.ticket.id, "T-1");
});

test("Route switch sends auto_reply to output 0 and everything else to output 1", () => {
  const expr = byName.Route.parameters.output.replace(/^=\{\{|\}\}$/g, "");
  const evalRoute = (route) => vm.runInNewContext(expr, { $json: { route } });
  assert.equal(evalRoute("auto_reply"), 0);
  assert.equal(evalRoute("human_review"), 1);
});
