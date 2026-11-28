/* Server side: read and write the team's lineup in the settings store. */
import { usersReady } from "./users";
import { parseLineup, type Lineup } from "./lineup";

export async function readLineup(): Promise<Lineup | null> {
  const json = await (await usersReady()).lineup();
  if (!json) return null;
  try { return parseLineup(JSON.parse(json)); } catch { return null; }
}

export async function writeLineup(l: Lineup) {
  await (await usersReady()).setLineup(JSON.stringify(l));
}
