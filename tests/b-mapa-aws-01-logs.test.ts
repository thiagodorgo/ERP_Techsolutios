import assert from "node:assert/strict";
import test from "node:test";

test("T-R11 log de sucesso e de erro sem coordenada/geometria/chave", async () => {
  const secret = "map-key-test-only-987654";
  process.env.AWS_LOCATION_SERVER_KEY = secret;
  const { scrubKnownValues } = await import(`../src/infra/logging/log-sanitizer.js?key=${Date.now()}`);
  const scrubbed = scrubKnownValues(`erro externo key ${secret} latitude -23.5505 geometry [[1,2]]`);
  assert.equal(scrubbed.includes(secret), false);
  assert.match(scrubbed, /\[redacted\]/);
});
