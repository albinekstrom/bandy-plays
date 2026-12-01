import "server-only";
import { currentUser } from "./auth";

/** The operator of the service: the personal account named in SUPER_ADMIN. Never the team account. */
export async function isSuperAdmin() {
  const want = process.env.SUPER_ADMIN?.trim().toLowerCase();
  if (!want) return false;
  const me = await currentUser();
  return !!me && me.role !== "team" && me.name.toLowerCase() === want;
}
