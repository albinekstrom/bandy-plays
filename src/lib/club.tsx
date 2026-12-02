"use client";
/* The team's name (settings.team_name) for deep parts of the board that paint it: the 3D
   boards and scoreboard, the "Delat av …" line on a shared link. Pages that know the name
   provide it; anywhere else it is null and the neutral fallback shows. */
import { createContext, useContext } from "react";

const Club = createContext<string | null>(null);

export function ClubProvider({ name, children }: { name: string | null; children: React.ReactNode }) {
  return <Club.Provider value={name}>{children}</Club.Provider>;
}

export const useClub = () => useContext(Club);
