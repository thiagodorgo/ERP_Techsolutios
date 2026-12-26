import assert from "node:assert/strict";
import test from "node:test";
import { envSchema } from "../src/config/env.js";

test("CRED-LINK URL pública é opcional, preservada quando válida e recusa valor inválido", () => {
  const absent = envSchema.safeParse({ NODE_ENV: "test" });
  assert.equal(absent.success, true);
  if (!absent.success) throw new Error("schema inválido");
  assert.equal((absent.data as Record<string, unknown>).AUTHORITY_PORTAL_PUBLIC_URL, undefined);
  const valid = envSchema.safeParse({ NODE_ENV: "test", AUTHORITY_PORTAL_PUBLIC_URL: "https://portal.example" });
  assert.equal(valid.success, true);
  if (!valid.success) throw new Error("schema inválido");
  assert.equal((valid.data as Record<string, unknown>).AUTHORITY_PORTAL_PUBLIC_URL, "https://portal.example");
  const invalid = envSchema.safeParse({ NODE_ENV: "test", AUTHORITY_PORTAL_PUBLIC_URL: "não-é-url" });
  assert.equal(invalid.success, false);
});
