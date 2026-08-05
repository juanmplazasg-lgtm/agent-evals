import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { runAgent } from "./agent.js";
import { PROVIDER, MODEL } from "./providers/index.js";
import { evalToolChoice, evalGrounded, evalAbstain, evalJudge, type Case, type Score } from "./evals/index.js";

const cases: Case[] = JSON.parse(readFileSync(new URL("../cases/cases.json", import.meta.url), "utf8"));
const only = process.argv.find((a) => a.startsWith("--only="))?.split("=")[1];
const skipJudge = process.argv.includes("--no-judge");
const selected = only ? cases.filter((c) => c.id === only) : cases;

const G = "\x1b[32m", R = "\x1b[31m", D = "\x1b[2m", X = "\x1b[0m";
const mark = (p: boolean) => (p ? `${G}pass${X}` : `${R}FAIL${X}`);

/**
 * Wiring check that costs nothing. The container smoke test in CI calls this:
 * it proves the image starts, resolves its provider and can read the cases,
 * without spending a token or needing a credential.
 */
if (process.argv.includes("--dry-run")) {
  console.log(`agent-evals · provider=${PROVIDER} · model=${MODEL} · ${selected.length} case(s) loaded`);
  process.exit(0);
}

const rows: { id: string; scores: Score[]; answer: string; tools: string[] }[] = [];

console.log(`\nagent-evals · provider=${PROVIDER} · model=${MODEL} · ${selected.length} case(s)\n`);

for (const c of selected) {
  process.stdout.write(`${D}running${X} ${c.id} … `);
  let scores: Score[] = [];
  let answer = "";
  let tools: string[] = [];
  try {
    const trace = await runAgent(c.question);
    answer = trace.answer;
    tools = trace.toolCalls.map((t) => t.name);
    scores = [evalToolChoice(c, trace), evalGrounded(c, trace), evalAbstain(c, trace)];
    if (!skipJudge) scores.push(await evalJudge(c, trace));
  } catch (err) {
    scores = [{ name: "error", pass: false, detail: (err as Error).message }];
  }
  rows.push({ id: c.id, scores, answer, tools });
  console.log(scores.map((s) => `${s.name}:${mark(s.pass)}`).join("  "));
  for (const s of scores.filter((s) => !s.pass)) console.log(`   ${D}└ ${s.name}: ${s.detail}${X}`);
}

/* ───────────────────────────── summary ───────────────────────────── */

const byCheck = new Map<string, { pass: number; total: number }>();
for (const r of rows)
  for (const s of r.scores) {
    const e = byCheck.get(s.name) ?? { pass: 0, total: 0 };
    e.total++;
    if (s.pass) e.pass++;
    byCheck.set(s.name, e);
  }

console.log("\n" + "─".repeat(52));
for (const [name, e] of byCheck) {
  const pct = Math.round((e.pass / e.total) * 100);
  console.log(`${name.padEnd(14)} ${String(e.pass).padStart(2)}/${e.total}  ${pct}%`);
}
const allPass = rows.filter((r) => r.scores.every((s) => s.pass)).length;
console.log("─".repeat(52));
console.log(`cases fully passing: ${allPass}/${rows.length}\n`);

mkdirSync(new URL("../reports/", import.meta.url), { recursive: true });
const stamp = process.env.RUN_ID ?? String(rows.length) + "-" + PROVIDER;
writeFileSync(
  new URL(`../reports/report-${stamp}.json`, import.meta.url),
  JSON.stringify({ provider: PROVIDER, model: MODEL, rows }, null, 2)
);
console.log(`${D}report written to reports/report-${stamp}.json${X}\n`);

if (allPass < rows.length) process.exitCode = 1;
