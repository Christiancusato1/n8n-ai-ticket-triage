// Turns the Claude API response into a validated triage result and a route.
// Runs inside an n8n Code node ("Run Once for Each Item") and in Node tests.

const ENUMS = {
  category: ["billing", "technical", "account", "sales", "other"],
  priority: ["low", "medium", "high", "urgent"],
  sentiment: ["positive", "neutral", "negative"],
  language: ["es", "en", "it", "pt", "other"],
};

const MIN_CONFIDENCE_FOR_AUTO = 0.6;

function validateTriage(t) {
  const problems = [];
  if (!t || typeof t !== "object") return ["triage is not an object"];
  for (const [field, allowed] of Object.entries(ENUMS)) {
    if (!allowed.includes(t[field])) problems.push(`${field} must be one of ${allowed.join("/")}`);
  }
  for (const field of ["summary", "suggested_reply"]) {
    if (typeof t[field] !== "string" || !t[field].trim()) problems.push(`${field} must be a non-empty string`);
  }
  if (typeof t.needs_human !== "boolean") problems.push("needs_human must be a boolean");
  if (typeof t.confidence !== "number" || t.confidence < 0 || t.confidence > 1) {
    problems.push("confidence must be a number between 0 and 1");
  }
  return problems;
}

function decideRoute(triage) {
  if (triage.needs_human) return { route: "human_review", reason: "model flagged needs_human" };
  if (triage.priority === "urgent") return { route: "human_review", reason: "urgent priority" };
  if (triage.confidence < MIN_CONFIDENCE_FOR_AUTO) {
    return { route: "human_review", reason: `low confidence (${triage.confidence})` };
  }
  return { route: "auto_reply", reason: "confident, non-urgent, no human needed" };
}

// n8n's HTTP node reports API failures as `401 - "{\"type\":\"error\",...}"`.
// Pull out the status and Anthropic's error type/message when present.
function apiErrorMessage(err) {
  const raw = String(err.message ?? err.type ?? JSON.stringify(err));
  const m = raw.match(/^(\d{3}) - "?([\s\S]*?)"?$/);
  if (m) {
    try {
      const inner = JSON.parse(m[2].replace(/\\"/g, '"'));
      if (inner.error) return `${m[1]} ${inner.error.type}: ${inner.error.message}`;
    } catch {
      // not JSON: fall through to the raw message
    }
  }
  return raw;
}

function failure(ticket, reason) {
  return {
    ticket,
    triage: null,
    route: "human_review",
    reason,
    slack_text: `:warning: Ticket ${ticket?.id ?? "?"} could not be triaged automatically (${reason}). Please review: "${ticket?.subject ?? ""}"`,
  };
}

function parseClaudeResponse(apiResponse, ticket) {
  const res = apiResponse ?? {};
  if (res.error) {
    return failure(ticket, `API error: ${apiErrorMessage(res.error)}`);
  }
  if (res.stop_reason === "refusal") return failure(ticket, "model declined the request");
  if (res.stop_reason === "max_tokens") return failure(ticket, "response was cut off (max_tokens)");

  // Content can also hold thinking or fallback blocks; the JSON is in the text block.
  const text = (res.content ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  if (!text) return failure(ticket, "no text in response");

  let triage;
  try {
    triage = JSON.parse(text);
  } catch {
    return failure(ticket, "response was not valid JSON");
  }
  const problems = validateTriage(triage);
  if (problems.length) return failure(ticket, `invalid triage: ${problems.join("; ")}`);

  const { route, reason } = decideRoute(triage);
  const icon = route === "auto_reply" ? ":white_check_mark:" : ":rotating_light:";
  const slack_text =
    `${icon} *${triage.priority.toUpperCase()}* ${triage.category} ticket ${ticket?.id ?? ""}: ${triage.summary}\n` +
    `Route: ${route} (${reason}) · sentiment ${triage.sentiment} · confidence ${triage.confidence}\n` +
    `Draft reply (${triage.language}):\n>${triage.suggested_reply.replace(/\n/g, "\n>")}`;

  return { ticket, triage, route, reason, model: res.model ?? null, slack_text };
}

// --- n8n-export ---
if (typeof module !== "undefined") {
  module.exports = { parseClaudeResponse, validateTriage, decideRoute, MIN_CONFIDENCE_FOR_AUTO };
}
