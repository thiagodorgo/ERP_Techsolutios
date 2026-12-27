import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ClosedCTeIssuer,
  CTeDispatchClosedError,
  type CTeIssuerPort,
} from "../src/modules/fiscal/cte-issuer.port.js";

test("T-09 porta fechada recusa emissão e consulta sem chamar rede", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("unexpected network call");
  };
  try {
    const issuer = new ClosedCTeIssuer();
    await assert.rejects(issuer.issue({ stableKey: "action-1" }), CTeDispatchClosedError);
    await assert.rejects(issuer.lookup("action-1"), CTeDispatchClosedError);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("T-09 dublê preserva chave estável e incerteza sem identificador", async () => {
  const keys: string[] = [];
  const issuer: CTeIssuerPort = {
    async issue(request) {
      keys.push(request.stableKey);
      return { kind: "unknown" };
    },
    async lookup(stableKey) {
      keys.push(stableKey);
      return { kind: "unknown" };
    },
  };
  const issue = await issuer.issue({ stableKey: "action-1" });
  const lookup = await issuer.lookup("action-1");
  assert.deepEqual(keys, ["action-1", "action-1"]);
  assert.deepEqual(issue, { kind: "unknown" });
  assert.deepEqual(lookup, { kind: "unknown" });
});
