import "server-only";
import { cookies } from "next/headers";
import { currentUser } from "./auth";
import { COOKIE } from "./session";
import { VERIFIED_COOKIE, superAdminConfig, superAdminOk } from "./twofactor";

/** The operator of the service: the personal account named in SUPER_ADMIN, logged in with
    the TOTP code (SUPER_ADMIN_TOTP; see twofactor.ts). Never the team account. */
export async function isSuperAdmin() {
  const cfg = superAdminConfig();
  if (!cfg) return false;
  const me = await currentUser();
  const jar = await cookies();
  return superAdminOk(cfg, me, jar.get(COOKIE)?.value, jar.get(VERIFIED_COOKIE)?.value);
}
