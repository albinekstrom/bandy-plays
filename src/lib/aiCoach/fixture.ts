/* Canned drafts: for the tests and, in local dev only (AI_FAKE=1, never in a production
   build), as the answer instead of a call to Claude, so the panel and its preview can be
   tried without an API key. */
import type { Draft } from "./draft";
import type { AiClient, AiMessage } from "./claude";

/** A counter-attack along the left wing, three passes, the shot from the right (bandy). */
export const NEW_PLAY_DRAFT: Draft = {
  title: "Kontring via vänsterkanten",
  ball: "VB",
  pieces: [
    { ref: "MV", side: "us", code: "MV", x: 1.5, y: 32.5 },
    { ref: "L", side: "us", code: "L", x: 10, y: 32.5 },
    { ref: "VB", side: "us", code: "VB", x: 22, y: 18 },
    { ref: "HB", side: "us", code: "HB", x: 22, y: 47 },
    { ref: "VH", side: "us", code: "VH", x: 32, y: 12 },
    { ref: "HH", side: "us", code: "HH", x: 32, y: 53 },
    { ref: "VM", side: "us", code: "VM", x: 40, y: 22 },
    { ref: "MM", side: "us", code: "MM", x: 44, y: 32.5 },
    { ref: "HM", side: "us", code: "HM", x: 40, y: 45 },
    { ref: "VT", side: "us", code: "VT", x: 56, y: 8 },
    { ref: "HT", side: "us", code: "HT", x: 58, y: 55 },
    { ref: "T1", side: "them", code: "", x: 103.5, y: 32.5 },
    { ref: "T2", side: "them", code: "", x: 88, y: 32.5 },
    { ref: "T3", side: "them", code: "", x: 72, y: 15 },
    { ref: "T4", side: "them", code: "", x: 72, y: 50 },
    { ref: "T5", side: "them", code: "", x: 60, y: 25 },
    { ref: "T6", side: "them", code: "", x: 60, y: 40 },
    { ref: "T7", side: "them", code: "", x: 48, y: 18 },
    { ref: "T8", side: "them", code: "", x: 48, y: 32.5 },
    { ref: "T9", side: "them", code: "", x: 48, y: 47 },
    { ref: "T10", side: "them", code: "", x: 36, y: 28 },
    { ref: "T11", side: "them", code: "", x: 36, y: 40 },
  ],
  steps: [
    {
      text: "VB vinner bollen och spelar direkt upp till VH längs vänsterkanten.",
      runs: [{ ref: "VH", path: [{ x: 40, y: 8 }] }, { ref: "VT", path: [{ x: 68, y: 6 }] }],
      pass: { from: "VB", to: "VH", lob: false },
    },
    {
      text: "VH driver framåt och hittar VT i djupled, HT drar in mot mitten.",
      runs: [
        { ref: "VH", path: [{ x: 50, y: 9 }, { x: 56, y: 11 }] },
        { ref: "VT", path: [{ x: 80, y: 8 }] },
        { ref: "HT", path: [{ x: 70, y: 50 }, { x: 80, y: 44 }] },
        { ref: "MM", path: [{ x: 64, y: 30 }] },
        { ref: "T3", path: [{ x: 78, y: 12 }] },
      ],
      pass: { from: "VH", to: "VT", lob: false },
    },
    {
      text: "VT driver in mot straffområdet och slår in bollen till HT.",
      runs: [
        { ref: "VT", path: [{ x: 90, y: 14 }] },
        { ref: "HT", path: [{ x: 90, y: 41 }] },
        { ref: "MM", path: [{ x: 80, y: 33 }] },
        { ref: "T2", path: [{ x: 95, y: 26 }] },
      ],
      pass: { from: "VT", to: "HT", lob: false },
    },
    {
      text: "HT tar med sig bollen ett par meter och avslutar mot bortre stolpen.",
      runs: [{ ref: "HT", path: [{ x: 94, y: 38 }] }, { ref: "MM", path: [{ x: 88, y: 31 }] }],
      pass: null,
    },
  ],
};

/** Next steps for a play in the sport's starting shape (the goalkeeper has the ball). */
export const NEXT_STEPS_DRAFT: Draft = {
  title: "",
  ball: "",
  pieces: [],
  steps: [
    {
      text: "MV rullar ut till VB som tar emot på kanten.",
      runs: [{ ref: "VB", path: [{ x: 18, y: 8 }] }],
      pass: { from: "MV", to: "VB", lob: false },
    },
    {
      text: "VB driver upp och spelar VH i fart.",
      runs: [{ ref: "VB", path: [{ x: 30, y: 7 }] }, { ref: "VH", path: [{ x: 42, y: 9 }] }],
      pass: { from: "VB", to: "VH", lob: false },
    },
  ],
};

/** A stand-in for the SDK client that answers with a canned draft (dev and tests). */
export function fakeClient(answer: (system: string, user: string) => unknown = (_s, user) => (user.includes("Action: a new play") ? NEW_PLAY_DRAFT : NEXT_STEPS_DRAFT)): AiClient {
  return {
    beta: {
      messages: {
        stream(params) {
          const system = Array.isArray(params.system) ? params.system.map((b: { text: string }) => b.text).join("") : String(params.system ?? "");
          const m = params.messages[0];
          const user = typeof m.content === "string" ? m.content : "";
          const msg: AiMessage = {
            model: params.model,
            stop_reason: "end_turn",
            content: [{ type: "text", text: JSON.stringify(answer(system, user)), citations: null }],
            usage: { input_tokens: 400, output_tokens: 1800, cache_read_input_tokens: 2400, cache_creation_input_tokens: 0 } as AiMessage["usage"],
          };
          return { finalMessage: async () => msg };
        },
      },
    },
  };
}
