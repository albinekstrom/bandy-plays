/* Comments on a play: one thread per play, a comment optionally tied to a step
   (and the line it was on). Neon when DATABASE_URL is set, otherwise
   .data/comments.json (dev only). Kept apart from the play's jsonb data, so the
   editor's autosave never touches them. */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { TEAM_NAME } from "./users";

export const MAX_COMMENT = 1000;
export const MAX_AUTHOR = 30;

export type Comment = {
  id: string;
  playId: string;
  /** step index (0-based) the comment is about, or null for the whole play */
  step: number | null;
  /** the line the step is on: null = main line, else a variant id */
  line: string | null;
  /** the name shown: the account's name, or the name typed on the team account */
  author: string;
  /** the account that wrote it (lowercase); never sent to the browser */
  account: string;
  body: string;
  createdAt: string;
};

export type NewComment = Omit<Comment, "id" | "createdAt">;

interface CommentStore {
  /** Oldest first. */
  list(playId: string): Promise<Comment[]>;
  add(c: NewComment): Promise<Comment>;
  get(id: string): Promise<Comment | null>;
  remove(id: string): Promise<void>;
  /** When the play is removed. */
  removeForPlay(playId: string): Promise<void>;
  /** How many comments each play has (plays without comments are left out). */
  counts(): Promise<Record<string, number>>;
}

const FILE = join(process.cwd(), ".data", "comments.json");
const readAll = () => readJson<Comment[]>(FILE, []);

const fileStore: CommentStore = {
  async list(playId) { return (await readAll()).filter(c => c.playId === playId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); },
  async add(c) {
    return locked(FILE, async () => {
      const all = await readAll();
      const made: Comment = { ...c, id: randomUUID(), createdAt: new Date().toISOString() };
      all.push(made);
      await writeJson(FILE, all);
      return made;
    });
  },
  async get(id) { return (await readAll()).find(c => c.id === id) ?? null; },
  async remove(id) {
    return locked(FILE, async () => { await writeJson(FILE, (await readAll()).filter(c => c.id !== id)); });
  },
  async removeForPlay(playId) {
    return locked(FILE, async () => { await writeJson(FILE, (await readAll()).filter(c => c.playId !== playId)); });
  },
  async counts() {
    const n: Record<string, number> = {};
    for (const c of await readAll()) n[c.playId] = (n[c.playId] ?? 0) + 1;
    return n;
  },
};

type Row = { id: string; play_id: string; step: number | null; line: string | null; author: string; account: string; body: string; created_at: string | Date };
const toComment = (r: Row): Comment => ({
  id: r.id, playId: r.play_id, step: r.step, line: r.line, author: r.author, account: r.account, body: r.body,
  createdAt: new Date(r.created_at).toISOString(),
});
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

function neonStore(url: string): CommentStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // a new table only: nothing existing changes
  const init = () => (ready ??= (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS comments (
        id uuid PRIMARY KEY,
        play_id uuid NOT NULL,
        step integer,
        line text,
        author text NOT NULL,
        account text NOT NULL,
        body text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS comments_play ON comments (play_id, created_at)`;
  })().catch(e => { ready = null; throw e; }));
  return {
    async list(playId) {
      if (!isUuid(playId)) return [];
      await init();
      return ((await sql`SELECT * FROM comments WHERE play_id = ${playId} ORDER BY created_at, id`) as Row[]).map(toComment);
    },
    async add(c) {
      await init();
      const rows = (await sql`
        INSERT INTO comments (id, play_id, step, line, author, account, body)
        VALUES (${randomUUID()}, ${c.playId}, ${c.step}, ${c.line}, ${c.author}, ${c.account}, ${c.body})
        RETURNING *`) as Row[];
      return toComment(rows[0]);
    },
    async get(id) {
      if (!isUuid(id)) return null;
      await init();
      const r = ((await sql`SELECT * FROM comments WHERE id = ${id}`) as Row[])[0];
      return r ? toComment(r) : null;
    },
    async remove(id) {
      if (!isUuid(id)) return;
      await init();
      await sql`DELETE FROM comments WHERE id = ${id}`;
    },
    async removeForPlay(playId) {
      if (!isUuid(playId)) return;
      await init();
      await sql`DELETE FROM comments WHERE play_id = ${playId}`;
    },
    async counts() {
      await init();
      const rows = (await sql`SELECT play_id, count(*)::int AS n FROM comments GROUP BY play_id`) as { play_id: string; n: number }[];
      return Object.fromEntries(rows.map(r => [r.play_id, Number(r.n)]));
    },
  };
}

let chosen: CommentStore | null = null;
export function comments(): CommentStore {
  return (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
}

/** What the browser gets: no account names, but whether this viewer may remove it and
    whether the team login wrote it (`team`; its author is then marked, e.g. "Anna (laget)"). */
export type CommentView = Omit<Comment, "account" | "playId"> & { canRemove: boolean; team: boolean; coach?: boolean };

/** Admins remove any comment; a personal account its own. The shared team account removes
    none, since everyone on it is the same user. */
export function canRemove(c: Comment, me: { name: string; role: string }) {
  return me.role === "admin" || (me.role !== "team" && c.account === me.name);
}

/** `teamAuthor` marks a name typed on the team login (t.comments.teamAuthor), so it can
    never pass for a trainer's (whose name is his account's, in capitals). `coaches` are the
    admin accounts' names: their comments are tagged "Tränare" (`coach`). */
export const view = (c: Comment, me: { name: string; role: string }, teamAuthor: (name: string) => string, coaches?: ReadonlySet<string>): CommentView => {
  const { account: _a, playId: _p, ...rest } = c;
  void _a; void _p;
  const team = c.account === TEAM_NAME;
  return { ...rest, author: team ? teamAuthor(c.author) : c.author, team, coach: !team && !!coaches?.has(c.account), canRemove: canRemove(c, me) };
};
