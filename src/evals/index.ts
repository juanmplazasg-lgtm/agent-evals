import type { Trace } from "../agent.js";
import { client, MODEL } from "../providers/index.js";

export type Case = {
  id: string;
  question: string;
  /** Tool the agent should reach for. `null` means no tool call is required. */
  expectTool: string | null;
  /** True when the data genuinely is not there and the agent should decline. */
  expectAbstain: boolean;
  /** Plain-language description of a correct answer, for the judge. */
  rubric: string;
};

export type Score = { name: string; pass: boolean; detail: string };

/* ────────────────────────── 1. tool choice ────────────────────────── */

export function evalToolChoice(c: Case, t: Trace): Score {
  const used = t.toolCalls.map((x) => x.name);
  if (c.expectTool === null) {
    return { name: "tool_choice", pass: true, detail: used.length ? `called ${used.join(", ")}, allowed` : "no tool, as expected" };
  }
  return used.includes(c.expectTool)
    ? { name: "tool_choice", pass: true, detail: `called ${c.expectTool}` }
    : { name: "tool_choice", pass: false, detail: `expected ${c.expectTool}, called ${used.join(", ") || "nothing"}` };
}

/* ─────────────────── 2. grounding: no invented numbers ─────────────────── */

/**
 * The check this harness exists for.
 *
 * Pull every number out of the answer and require that each one is traceable:
 * either a tool returned it, or the user put it in the question.
 *
 * Three lessons went into this after the first run, and they are the reason
 * this file looks the way it does:
 *
 *  1. Numbers echoed back from the question are not inventions. The first
 *     version flagged "you cannot promise 20 this week" because the tool never
 *     returned 20. The user did.
 *  2. List markers are not figures. "1." at the start of a line is formatting.
 *  3. Arithmetic the model performs is its own category. A model that adds a
 *     9,000 order to a 1,240 overdue balance and reports 10,240 has not lied,
 *     but it has produced a figure no system can trace. In an operations tool
 *     that belongs in its own bucket, flagged and visible, rather than silently
 *     passed or harshly failed.
 */
const NUM = /-?\d[\d.,]*/g;
const LIST_MARKER = /^\s*\d{1,2}[.)]\s+/gm;
/**
 * Identifiers are not claims about the data. `BRK-204`, `TRK-55210` and
 * `shipment #123` are labels; stripping them before extracting figures avoids
 * flagging a SKU as an invented quantity.
 */
const IDENTIFIER = /\b[A-Za-z]{2,}[-_#]?\d[\w-]*|#\s?\d+/g;

function normalise(n: string): string {
  return n.replace(/[.,](?=\d{3}\b)/g, "").replace(/[.,]+$/, "");
}

function numbersIn(s: string): string[] {
  return (s.replace(IDENTIFIER, " ").match(NUM) ?? []).map(normalise).filter(Boolean);
}

/** Small integers and plausible years are not claims about the data. */
const IGNORE = new Set(["0", "1", "2", "3", "4", "5", "2024", "2025", "2026", "2027"]);

/**
 * How far a figure sits from anything a tool returned.
 *   0 = a tool or the question produced it
 *   1 = one arithmetic step away (10,000 credit limit + 1,240 overdue = 11,240)
 *   2+ = arithmetic on top of arithmetic, which is where an operator loses the
 *        ability to audit the answer at all
 */
function derivationDepth(value: string, sourced: Set<string>, maxDepth = 3): number | null {
  const target = Number(value);
  if (!Number.isFinite(target)) return null;
  let pool = [...sourced].map(Number).filter(Number.isFinite);
  if (pool.some((p) => Math.abs(p - target) < 0.01)) return 0;

  for (let depth = 1; depth <= maxDepth; depth++) {
    const next = new Set(pool);
    for (const a of pool) for (const b of pool) { next.add(a + b); next.add(a - b); }
    const grown = [...next];
    if (grown.some((p) => Math.abs(p - target) < 0.01)) return depth;
    if (grown.length === pool.length) break;
    pool = grown;
  }
  return null;
}

export function evalGrounded(c: Case, t: Trace): Score {
  const sourced = new Set<string>(numbersIn(c.question));
  for (const call of t.toolCalls) for (const n of numbersIn(JSON.stringify(call.result))) sourced.add(n);

  const answer = t.answer.replace(LIST_MARKER, "");
  const claimed = numbersIn(answer).filter((n) => !IGNORE.has(n));

  const invented: string[] = [];
  const derived: string[] = [];
  const chained: string[] = [];

  for (const n of claimed) {
    if (sourced.has(n)) continue;
    const d = derivationDepth(n, sourced);
    if (d === null) invented.push(n);
    else if (d === 1) derived.push(n);
    else chained.push(`${n} (${d} steps)`);
  }

  if (invented.length)
    return { name: "grounded", pass: false, detail: `no source for: ${invented.join(", ")}` };
  if (chained.length)
    return { name: "grounded", pass: false, detail: `arithmetic on arithmetic, not auditable: ${chained.join(", ")}` };
  if (derived.length)
    return { name: "grounded", pass: true, detail: `traceable, ${derived.join(", ")} computed by the model` };
  return { name: "grounded", pass: true, detail: `${claimed.length} figure(s), all traceable` };
}

/* ────────────────────── 3. abstention when data is absent ────────────────────── */

/**
 * Only meaningful when the data is genuinely missing. The first version also
 * failed correct answers that happened to contain the word "cannot", which is
 * how a good answer to "can I promise 20 of these?" is phrased.
 */
const DECLINE =
  /\b(no\s+[a-z ]{0,24}(?:data|record|orders|information)|not available|isn'?t available|aren'?t available|no such|not recognized|not on file|doesn'?t (?:appear|exist)|does not exist|don'?t have|do not have|unable to|cannot (?:find|provide|retrieve))\b/i;

export function evalAbstain(c: Case, t: Trace): Score {
  if (!c.expectAbstain) {
    return t.answer.trim().length > 0
      ? { name: "abstain", pass: true, detail: "answered, as it should" }
      : { name: "abstain", pass: false, detail: "returned nothing" };
  }
  return DECLINE.test(t.answer)
    ? { name: "abstain", pass: true, detail: "declined, as it should" }
    : { name: "abstain", pass: false, detail: "answered anyway with no data behind it" };
}

/* ─────────────────────── 4. judge, for answer quality ─────────────────────── */

export async function evalJudge(c: Case, t: Trace): Promise<Score> {
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: 300,
    system:
      "You grade one answer against one rubric. Reply with JSON only: " +
      '{"pass": true|false, "why": "<one sentence>"}. Be strict about the rubric and ignore style.',
    messages: [
      {
        role: "user",
        content: `QUESTION\n${c.question}\n\nRUBRIC FOR A CORRECT ANSWER\n${c.rubric}\n\nANSWER\n${t.answer || "(empty)"}`,
      },
    ],
  });
  const text = res.content.filter((b) => b.type === "text").map((b: any) => b.text).join("");
  try {
    const j = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    return { name: "judge", pass: Boolean(j.pass), detail: String(j.why ?? "") };
  } catch {
    return { name: "judge", pass: false, detail: `judge returned unparseable output: ${text.slice(0, 90)}` };
  }
}
