/**
 * Validates the case file without calling a model.
 *
 * This exists because of a real failure. The first run of this suite graded the
 * harness rather than the model: four of five failures were bugs in my own
 * checks, and one of them was a case whose expected tool name no longer matched
 * anything the agent could call. A model was billed to discover a typo.
 *
 * So the cheap checks run first, in CI, on every push.
 */
import { readFileSync } from "node:fs";
import { TOOLS } from "./tools.js";
import type { Case } from "./evals/index.js";

const cases: Case[] = JSON.parse(readFileSync(new URL("../cases/cases.json", import.meta.url), "utf8"));
const toolNames = new Set(TOOLS.map((t) => t.name));

const problems: string[] = [];
const seen = new Set<string>();

for (const [i, c] of cases.entries()) {
  const at = `case ${i} (${c.id ?? "no id"})`;

  if (!c.id) problems.push(`${at}: missing id`);
  else if (seen.has(c.id)) problems.push(`${at}: duplicate id`);
  else seen.add(c.id);

  if (!c.question?.trim()) problems.push(`${at}: missing question`);
  if (!c.rubric?.trim()) problems.push(`${at}: missing rubric, the judge has nothing to grade against`);

  if (typeof c.expectAbstain !== "boolean") problems.push(`${at}: expectAbstain must be true or false`);

  // The bug that cost a billed run.
  if (c.expectTool !== null && !toolNames.has(c.expectTool))
    problems.push(`${at}: expectTool "${c.expectTool}" is not a tool the agent can call`);

  // A case cannot both require a tool and expect the agent to decline for lack
  // of data. One of the two is wrong and the suite would score it as noise.
  if (c.expectAbstain && c.expectTool === null && !/not|no |unavailable|missing/i.test(c.rubric))
    problems.push(`${at}: expects abstention but the rubric does not describe declining`);
}

if (!cases.length) problems.push("the case file is empty");

if (problems.length) {
  console.error(`\n${cases.length} case(s) checked, ${problems.length} problem(s):\n`);
  for (const p of problems) console.error(`  ${p}`);
  console.error("");
  process.exit(1);
}

const tools = [...toolNames].join(", ");
console.log(`${cases.length} cases valid · ${toolNames.size} tools available (${tools})`);
