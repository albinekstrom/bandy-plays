/* A new TOTP secret for the super-admin (SUPER_ADMIN_TOTP).
   Usage: npx tsx scripts/totp-new.ts <accountname>   (or: npm run totp:new -- <accountname>)
   Prints the base32 secret, the otpauth:// URI and a QR code to scan with an authenticator app.
   Nothing is stored: put the secret in SUPER_ADMIN_TOTP (Vercel env / .env.local) yourself. */
import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { base32Encode, otpauthUri } from "../src/lib/totp";

const account = process.argv[2]?.trim().toLowerCase();
if (!account || process.argv.length > 3) {
  console.error("usage: npx tsx scripts/totp-new.ts <accountname>");
  process.exit(1);
}
const secret = base32Encode(randomBytes(20));
const uri = otpauthUri(secret, account, "Lovtac");
console.log(`SUPER_ADMIN_TOTP=${secret}\n\n${uri}\n`);
QRCode.toString(uri, { type: "terminal", small: true }).then(qr => console.log(qr));
