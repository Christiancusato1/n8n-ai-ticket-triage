const test = require("node:test");
const assert = require("node:assert/strict");
const { parseClaudeResponse, validateTriage, decideRoute } = require("../src/parse-response.js");

const ticket = { id: "T-9", subject: "Login broken" };

const goodTriage = {
  category: "technical",
  priority: "medium",
  sentiment: "neutral",
  language: "en",
  summary: "Customer cannot log in after password reset.",
  suggested_reply: "Hi! Sorry about that.\nCould you try clearing your cache?",
  needs_human: false,
  confidence: 0.9,
};

const apiOk = (triage, extraBlocks = []) => ({
  model: "claude-opus-5-5",
  stop_reason: "end_turn",
  content: [...extraBlocks, { type: "text", text: JSON.stringify(triage) }],
});

test("parses a good response into auto_reply", () => {
  const out = parseClaudeResponse(apiOk(goodTriage), ticket);
  assert.equal(out.route, "auto_reply");
  assert.deepEqual(out.triage, goodTriage);
  assert.equal(out.model, "claude-opus-5-5");
  assert.match(out.slack_text, /MEDIUM\* technical ticket T-9/);
  assert.match(out.slack_text, />Hi! Sorry about that.\n>Could you try/);
});

test("ignores thinking and fallback blocks around the text", () => {
  const out = parseClaudeResponse(
    apiOk(goodTriage, [
      { type: "thinking", thinking: "" },
      { type: "fallback", from: { model: "a" }, to: { model: "b" } },
    ]),
    ticket,
  );
  assert.equal(out.route, "auto_reply");
});

for (const [name, patch, reason] of [
  ["needs_human", { needs_human: true }, /needs_human/],
  ["urgent", { priority: "urgent" }, /urgent/],
  ["low confidence", { confidence: 0.4 }, /low confidence/],
]) {
  test(`routes to human_review on ${name}`, () => {
    const out = parseClaudeResponse(apiOk({ ...goodTriage, ...patch }), ticket);
    assert.equal(out.route, "human_review");
    assert.match(out.reason, reason);
  });
}

test("confidence exactly at the threshold is auto", () => {
  assert.equal(decideRoute({ ...goodTriage, confidence: 0.6 }).route, "auto_reply");
});

for (const [name, response, reason] of [
  ["API error", { error: { type: "overloaded_error", message: "Overloaded" } }, /API error: Overloaded/],
  ["refusal", { stop_reason: "refusal", content: [] }, /declined/],
  ["max_tokens", { stop_reason: "max_tokens", content: [{ type: "text", text: "{" }] }, /cut off/],
  ["no text", { stop_reason: "end_turn", content: [] }, /no text/],
  ["bad JSON", { stop_reason: "end_turn", content: [{ type: "text", text: "nope" }] }, /not valid JSON/],
  ["schema violation", apiOk({ ...goodTriage, priority: "critical" }), /priority must be one of/],
  ["null response", null, /no text/],
]) {
  test(`fails safe to human_review on ${name}`, () => {
    const out = parseClaudeResponse(response, ticket);
    assert.equal(out.route, "human_review");
    assert.equal(out.triage, null);
    assert.match(out.reason, reason);
    assert.match(out.slack_text, /could not be triaged/);
  });
}

test("unwraps the API error n8n's HTTP node reports", () => {
  // Exact shape captured from a real n8n 2.50 run with an invalid key.
  const n8nError = {
    error: {
      message:
        '401 - "{\\"type\\":\\"error\\",\\"error\\":{\\"type\\":\\"authentication_error\\",\\"message\\":\\"invalid x-api-key\\"},\\"request_id\\":\\"req_011Ci2An7u5GEY8Q7PtN8ULK\\"}"',
    },
  };
  const out = parseClaudeResponse(n8nError, ticket);
  assert.equal(out.reason, "API error: 401 authentication_error: invalid x-api-key");
});

test("validateTriage reports every problem", () => {
  const problems = validateTriage({ ...goodTriage, confidence: 2, needs_human: "no", summary: " " });
  assert.equal(problems.length, 3);
});
