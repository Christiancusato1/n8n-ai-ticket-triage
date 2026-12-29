#!/usr/bin/env node
// Validates triage results and applies the routing rules from SKILL.md.
// Usage: node scripts/route.mjs triage-results.json
// Reads one local JSON file and writes <name>.routed.json next to it. No network access.

import { readFileSync, writeFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ENUMS = {
  category: ["billing", "technical", "account", "sales", "other"],
  priority: ["low", "medium", "high", "urgent"],
  sentiment: ["positive", "neutral", "negative"],
  language: ["es", "en", "it", "pt", "other"],
};
const FIELDS = ["ticket_id", ...Object.keys(ENUMS), "summary", "suggested_reply", "needs_human", "confidence"];
const MIN_CONFIDENCE_FOR_AUTO = 0.6;
const PRIORITY_ORDER = ["urgent", "high", "medium", "low"];

export function validateTriage(t) {
  if (!t || typeof t !== "object" || Array.isArray(t)) return ["not an object"];
  const problems = [];
  for (const key of Object.keys(t)) {
    if (!FIELDS.includes(key)) problems.push(`unknown field "${key}"`);
  }
  if (typeof t.ticket_id !== "string" || !t.ticket_id.trim()) problems.push("ticket_id must be a non-empty string");
  for (const [field, allowed] of Object.entries(ENUMS)) {
    if (!allowed.includes(t[field])) problems.push(`${field} must be one of ${allowed.join("/")}`);
  }
  for (const field of ["summary", "suggested_reply"]) {
    if (typeof t[field] !== "string" || !t[field].trim()) problems.push(`${field} must be a non-empty string`);
  }
  if (typeof t.needs_human !== "boolean") problems.push("needs_human must be true or false");
  if (typeof t.confidence !== "number" || !(t.confidence >= 0 && t.confidence <= 1)) {
    problems.push("confidence must be a number between 0 and 1");
  }
  return problems;
}

export function decideRoute(t) {
  if (t.needs_human) return { route: "human_review", reason: "needs_human" };
  if (t.priority === "urgent") return { route: "human_review", reason: "urgent priority" };
  if (t.confidence < MIN_CONFIDENCE_FOR_AUTO) {
    return { route: "human_review", reason: `low confidence (${t.confidence})` };
  }
  return { route: "auto_reply", reason: "confident, not urgent, no human needed" };
}

function countBy(items, key) {
  const counts = {};
  for (const item of items) counts[item[key]] = (counts[item[key]] ?? 0) + 1;
  return counts;
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scripts/route.mjs <triage-results.json>");
    process.exit(2);
  }
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    console.error(`Could not read ${file} as JSON: ${err.message}`);
    process.exit(2);
  }
  const items = Array.isArray(data) ? data : [data];

  const routed = [];
  const invalid = [];
  items.forEach((t, i) => {
    const problems = validateTriage(t);
    if (problems.length) {
      invalid.push({ index: i, ticket_id: t?.ticket_id ?? null, problems });
    } else {
      routed.push({ ...t, ...decideRoute(t) });
    }
  });

  routed.sort(
    (a, b) =>
      (a.route === b.route ? 0 : a.route === "human_review" ? -1 : 1) ||
      PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority),
  );

  const outFile = file.replace(/\.json$/i, "") + ".routed.json";
  writeFileSync(outFile, JSON.stringify(routed, null, 2) + "\n");

  console.log(`Tickets: ${items.length} · valid: ${routed.length} · invalid: ${invalid.length}`);
  console.log("By route:", JSON.stringify(countBy(routed, "route")));
  console.log("By priority:", JSON.stringify(countBy(routed, "priority")));
  console.log("By category:", JSON.stringify(countBy(routed, "category")));
  for (const r of routed) {
    console.log(`- ${r.ticket_id} [${r.route}] ${r.priority} ${r.category}: ${r.reason}`);
  }
  if (invalid.length) {
    console.log("\nInvalid results (fix and run again):");
    for (const bad of invalid) {
      console.log(`- item ${bad.index}${bad.ticket_id ? ` (${bad.ticket_id})` : ""}: ${bad.problems.join("; ")}`);
    }
  }
  console.log(`\nWrote ${outFile}`);
  process.exit(invalid.length ? 1 : 0);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
