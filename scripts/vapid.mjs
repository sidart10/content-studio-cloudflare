// Makes Studio's VAPID key pair (the push sender's identity) and stores both halves as Worker secrets, piping the
// private key straight into `wrangler secret put` so it is never printed or written to disk.
//
//   node scripts/vapid.mjs            store a new pair on the deployed Worker (once, at deploy; a new pair means
//                                     every device has to turn notifications on again)
//   node scripts/vapid.mjs --local    write a throwaway pair to .dev.vars for `wrangler dev` (git-ignored)
//
// The Mac never needs the private key: it asks Studio to send (POST /api/push/send) and Studio signs.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { webcrypto as c } from "node:crypto";

const key = await c.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
const publicKey = Buffer.from(await c.subtle.exportKey("raw", key.publicKey)).toString("base64url");
const privateKey = (await c.subtle.exportKey("jwk", key.privateKey)).d;

if (process.argv.includes("--local")) {
  const file = ".dev.vars";
  const keep = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l && !/^VAPID_(PUBLIC|PRIVATE)_KEY=/.test(l)) : [];
  writeFileSync(file, [...keep, `VAPID_PUBLIC_KEY=${publicKey}`, `VAPID_PRIVATE_KEY=${privateKey}`, ""].join("\n"), { mode: 0o600 });
  console.log(`wrote a local test pair to ${file} (public ${publicKey.slice(0, 12)}…)`);
  process.exit(0);
}

for (const [name, value] of [["VAPID_PUBLIC_KEY", publicKey], ["VAPID_PRIVATE_KEY", privateKey]]) {
  const r = spawnSync("npx", ["wrangler", "secret", "put", name], { input: value, stdio: ["pipe", "inherit", "inherit"] });
  if (r.status !== 0) {
    console.error(`wrangler secret put ${name} failed`);
    process.exit(r.status ?? 1);
  }
}
console.log(`stored VAPID_PUBLIC_KEY (${publicKey.slice(0, 12)}…) and VAPID_PRIVATE_KEY as Worker secrets`);
