/* Who may remove which account (Inställningar). The store's remove() keeps the last-admin
   guard and checks the version and role seen here again, so this is the policy, not the lock.
   - the shared team account removes nobody (and is itself closed under "Dela", not here);
   - a trainer (admin) may remove another trainer or an old player account;
   - anyone with a personal account may remove their own (unless it is the last admin). */
import type { Role } from "./users";

export type RemovalProblem = "notLoggedIn" | "onlyAdmin" | "missing" | "teamAccount";

export function removalProblem(
  me: { name: string; role: Role } | null,
  target: { name: string; role: Role } | null,
): RemovalProblem | null {
  if (!me) return "notLoggedIn";
  if (me.role === "team") return "onlyAdmin";
  if (!target) return "missing";
  if (target.role === "team") return "teamAccount";
  if (target.name === me.name) return null;
  return me.role === "admin" ? null : "onlyAdmin";
}
