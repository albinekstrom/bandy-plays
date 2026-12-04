/* Eval of the AI coach against the real Claude API: ten fixed play descriptions (Swedish and
   English, new plays and next steps) through the same prompt, schema and checks as the app.
   Per description: whether the draft is valid after our checks, how many repairs it needed,
   tokens, cost in SEK and latency. Costs money: needs ANTHROPIC_API_KEY in this shell's
   environment. Not part of npm test.
   Usage: npm run ai:eval -- [--model claude-sonnet-5-5] [--effort medium] */
import { askForDraft, aiEffort, aiModel, realClient, type Effort } from "../src/lib/aiCoach/claude";
import { draftToNewPlay, draftToNextSteps } from "../src/lib/aiCoach/draft";
import { newPlayMessage, nextStepsMessage } from "../src/lib/aiCoach/prompt";
import { newPlayData } from "../src/lib/play";
import { DEFAULT_SPORT } from "../src/lib/sports";
import type { Tokens } from "../src/lib/aiCoach/usage";
import type { Locale } from "../src/lib/i18n";

const SEK_PER_USD = 10.5;
/** USD per million tokens: input, output, cache read, cache write (5 min = 1.25 x input). */
const PRICES: Record<string, { in: number; out: number; read: number }> = {
  "claude-sonnet-5-5": { in: 2, out: 10, read: 0.1 },
  "claude-opus-5-5": { in: 4, out: 20, read: 0.2 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, read: 0.01 },
};

const CASES: { mode: "new" | "next"; locale: Locale; text: string }[] = [
  { mode: "new", locale: "sv", text: "Kontring via vänsterkanten mot 4-3-3, tre passningar, avslut från höger" },
  { mode: "new", locale: "sv", text: "Uppspel från målvakten: MV till libero, libero byter sida till HB som spelar upp till HH på kanten" },
  { mode: "new", locale: "sv", text: "Hörnslag från höger: slagaren lägger bollen till skytten vid straffområdet som skjuter direkt" },
  { mode: "new", locale: "sv", text: "Vi vinner bollen på mitten, MM spelar djupt till VT som springer bakom backlinjen" },
  { mode: "new", locale: "sv", text: "Väggspel mellan HM och HT på högerkanten, sedan inlägg till VT vid bortre stolpen" },
  { mode: "new", locale: "en", text: "Counter-attack down the right wing, two quick passes, shot from the left" },
  { mode: "new", locale: "en", text: "Free stroke on the left free-stroke point: short pass to the side, then a lob into the box" },
  { mode: "new", locale: "en", text: "Switch of play: from the left back across to the right half, then a run into space behind their midfield" },
  { mode: "next", locale: "sv", text: "MV rullar ut till VB, VB driver upp längs kanten och spelar VH" },
  { mode: "next", locale: "en", text: "The keeper throws it to the right back, who passes forward to the right midfielder running into space" },
];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function costSek(model: string, t: Tokens): number | null {
  const p = PRICES[model] ?? PRICES[Object.keys(PRICES).find(k => model.startsWith(k)) ?? ""];
  if (!p) return null;
  const usd = (t.input * p.in + t.cacheWrite * p.in * 1.25 + t.cacheRead * p.read + t.output * p.out) / 1e6;
  return usd * SEK_PER_USD;
}

async function main() {
  const client = realClient();
  if (!client) { console.error("ANTHROPIC_API_KEY is not set"); process.exit(1); }
  const model = arg("model") ?? aiModel();
  const effort = (arg("effort") ?? aiEffort()) as Effort;
  const sport = DEFAULT_SPORT;
  console.log(`model ${model}, effort ${effort}, ${CASES.length} descriptions\n`);
  let valid = 0, totalSek = 0;
  for (const [i, c] of CASES.entries()) {
    const open = newPlayData(sport);
    const user = c.mode === "new" ? newPlayMessage(c.text, c.locale) : nextStepsMessage(c.text, c.locale, open.pieces, open.steps, "Eval");
    const t0 = Date.now();
    let line: string;
    try {
      const res = await askForDraft(client, sport, user, { model, effort });
      const ms = Date.now() - t0;
      const sek = costSek(res.model, res.tokens);
      totalSek += sek ?? 0;
      let verdict: string;
      if (!res.ok) verdict = `no (${res.outcome})`;
      else {
        const made = c.mode === "new" ? draftToNewPlay(res.draft, sport) : draftToNextSteps(open.pieces, open.steps, res.draft, sport);
        if (made.ok) valid++;
        verdict = made.ok ? `yes, ${made.repairs} repairs, ${res.draft.steps.length} steps` : `no (${made.problems.join(", ")})`;
      }
      const tk = res.tokens;
      line = `${verdict} | in ${tk.input} + cache read ${tk.cacheRead} + cache write ${tk.cacheWrite}, out ${tk.output} | ${sek === null ? "?" : sek.toFixed(3)} kr | ${(ms / 1000).toFixed(1)} s | ${res.model}`;
    } catch (e) {
      line = `error: ${e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e)}`;
    }
    console.log(`${i + 1}. [${c.mode} ${c.locale}] ${c.text}\n   ${line}`);
  }
  console.log(`\nvalid ${valid}/${CASES.length}, total ${totalSek.toFixed(2)} kr, ${(totalSek / CASES.length).toFixed(3)} kr per proposal`);
}

void main();
