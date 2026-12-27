import { derive } from "./auth/private-kdf.mjs";
import { deriveNative } from "./auth/private-kdf-node.mjs";
import { createHash, randomBytes } from "node:crypto";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { configDefaults, defineConfig } from "vitest/config";

// Test-only owner key (not a secret): the Worker is given only its SHA-256, exactly like production.
export const TEST_OWNER_KEY = "amo_test-only-owner-key-0000000000000000";

const fixtureKey = randomBytes(32);
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.example.jsonc" },
        miniflare: {
          serviceBindings: { ACCOUNT_KDF: process.env.PREFLIGHT_KDF === "native" ? deriveNative : derive },
          bindings: {
            TEST_MIGRATIONS: migrations,
            TEST_OWNER_KEY,
            BODY_KEYRING: JSON.stringify({ active: createHash("sha256").update(fixtureKey).digest("hex"), keys: [fixtureKey.toString("base64")] }),
            OWNER_KEY_SHA256: createHash("sha256").update(TEST_OWNER_KEY).digest("hex"),
            PUBLIC_BASE_URL: "https://mailbox.example.test",
          },
        },
      }),
    ],
    test: { include: ["test/**/*.test.{ts,mjs}"], setupFiles: ["./test/apply-migrations.ts"] },
  };
});
