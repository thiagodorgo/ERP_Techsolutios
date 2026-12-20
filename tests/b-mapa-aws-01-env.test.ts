import assert from "node:assert/strict";
import test from "node:test";

import { envSchema } from "../src/config/env.js";

test("T-R12 produção ligada sem chave/teto → recusa", () => {
  const invalid = envSchema.safeParse({ NODE_ENV: "production", AWS_LOCATION_ROUTES_ENABLED: "true" });
  assert.equal(invalid.success, false);
  assert.ok(!invalid.success && invalid.error.issues.some((issue) => issue.message === "aws_location_caps_required_in_production"));

  const disabled = envSchema.safeParse({ NODE_ENV: "test", AWS_LOCATION_ROUTES_ENABLED: "false" });
  assert.equal(disabled.success, true);
});
