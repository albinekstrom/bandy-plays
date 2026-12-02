"use client";
/* The empty playbook: the team's start formation on the rink, faint, as a chalk outline of
   what the first play starts from. Decorative. */
import { useMemo } from "react";
import PlayDiagram from "./PlayDiagram";
import { newPlayData } from "@/lib/play";
import { DEFAULT_SPORT } from "@/lib/sports";

export default function FormationRink() {
  const data = useMemo(() => newPlayData(DEFAULT_SPORT), []);
  return <PlayDiagram data={data} arrows="none" hideThem faint className="formation" />;
}
