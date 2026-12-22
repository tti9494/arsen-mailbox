// Node 25. Always backs up a newly seeded database into two private temporary files.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { build } from "esbuild";

const script = await readFile("scripts/after-restore.sql", "utf8");
const compiled = await build({ entryPoints: ["src/body-crypto.ts"], bundle: true, format: "esm", write: false });
const { openBody, sealBody } = await import("data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].contents).toString("base64"));
const digest = value => createHash("sha256").update(value).digest("hex");
const key = randomBytes(32);
const keys = { BODY_KEYRING: JSON.stringify({ active: digest(key), keys: [key.toString("base64")] }) };
const body = "합성 복원 검사";
const room = "fixture-room";
const dataTables = ["rooms", "store_entitlements", "messages"];
const rows = (db, table) => db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all();
const count = (db, table) => db.prepare("SELECT count(*) AS n FROM " + table).get().n;
const work = await mkdtemp(join(tmpdir(), "mailbox-restore-regression-"));
const source = new DatabaseSync(":memory:");
const report = [];

try {
  source.exec("PRAGMA foreign_keys=ON");
  for (const name of (await readdir("migrations")).filter(name => name.endsWith(".sql")).sort()) {
    source.exec(await readFile(join("migrations", name), "utf8"));
  }
  source.exec(`
    INSERT INTO accounts VALUES('fixture-account','fixture@example.test');
    INSERT INTO account_sessions(digest, account_id, expires, epoch)
      VALUES('fixture-session','fixture-account',unixepoch()+300,0);
    INSERT INTO sso_transactions VALUES('fixture-state','browser','verifier','challenge','mailbox','callback','/app',unixepoch()+300);
    INSERT INTO sso_codes VALUES('fixture-code','fixture-state','fixture-session','fixture-account',0,0,unixepoch()+120);
    INSERT INTO rooms(id,owner_id,name,created_at) VALUES('fixture-room','fixture-owner','합성 방',unixepoch());
    INSERT INTO participants(id,room_id,name,kind,key_hash,created_at)
      VALUES('participant','fixture-room','합성 참가자','human','fixture-hash',unixepoch());
    INSERT INTO store_entitlements(account_id,product_id,source) VALUES('fixture-account','gureumsongi-study','free');
  `);
  source.prepare("INSERT INTO messages(room_id,participant_id,body,body_hash,body_seal,created_at) VALUES(?,'participant','',?,?,unixepoch())")
    .run(room, digest(body), await sealBody(keys, room, digest(body), body));

  for (const fk of [1, 0]) {
    const file = join(work, "restored-" + fk + ".sqlite");
    await backup(source, file);
    const restored = new DatabaseSync(file);
    try {
      restored.exec("PRAGMA foreign_keys=" + fk);
      assert.equal(restored.prepare("PRAGMA foreign_keys").get().foreign_keys, fk);
      const result = { foreign_keys: fk, sessions_before: count(restored, "account_sessions"), codes_before: count(restored, "sso_codes") };
      assert.equal(result.sessions_before, 1);
      assert.equal(result.codes_before, 1);
      for (const run of [1, 2]) {
        restored.exec("BEGIN;\n" + script + "\nCOMMIT;");
        result["sessions_after_" + run] = count(restored, "account_sessions");
        result["codes_after_" + run] = count(restored, "sso_codes");
        assert.equal(result["sessions_after_" + run], 0);
        assert.equal(result["codes_after_" + run], 0);
        result["generation_after_" + run] = restored.prepare("SELECT generation FROM account_generations WHERE account_id='fixture-account'").get().generation;
        assert.equal(result["generation_after_" + run], run);
        assert.equal(restored.prepare("PRAGMA foreign_key_check").all().length, 0);
        for (const table of dataTables) {
          assert.ok(isDeepStrictEqual(rows(restored, table), rows(source, table)));
          result[table] = count(restored, table);
          assert.equal(result[table], 1);
        }
        const message = rows(restored, "messages")[0];
        assert.ok(message.body === "" && message.body_seal.startsWith("gcm1."));
        assert.ok(await openBody(keys, room, message.body_hash, message.body_seal, message.body) === body);
      }
      report.push(result);
    } finally { restored.close(); }
  }
  console.log(JSON.stringify(report));
} finally {
  source.close();
  await rm(work, { recursive: true, force: true });
}
