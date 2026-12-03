/* Server side: read and write a team's lineup in the settings store. */
import { usersReady } from "./users";
import { parseLineup, type Lineup } from "./lineup";

export async function readLineup(team: string): Promise<Lineup | null> {
  const json = await (await usersReady()).lineup(team);
  if (!json) return null;
  try { return parseLineup(JSON.parse(json)); } catch { return null; }
}

export async function writeLineup(team: string, l: Lineup) {
  await (await usersReady()).setLineup(team, JSON.stringify(l));
}
