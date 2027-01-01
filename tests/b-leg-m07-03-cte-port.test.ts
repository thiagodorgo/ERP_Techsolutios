import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dispatchNextPendingCte,
  resolveStalledCteDispatch,
  type CteDispatchRepository,
} from "../src/modules/fiscal/cte-dispatch.jobs.js";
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

test("T-09 canal desligado não reclama documento nem contata emissor", async () => {
  const calls: string[] = [];
  const repository: CteDispatchRepository = {
    async claimPending() { calls.push("claimPending"); return null; },
    async claimStalled() { calls.push("claimStalled"); return null; },
    async markSent() { calls.push("markSent"); return true; },
    async markUnknown() { calls.push("markUnknown"); return true; },
    async markAccepted() { calls.push("markAccepted"); return true; },
    async markRejected() { calls.push("markRejected"); return true; },
  };
  const issuer: CTeIssuerPort = {
    async issue() { calls.push("issue"); return { kind: "unknown" }; },
    async lookup() { calls.push("lookup"); return { kind: "unknown" }; },
  };
  const dependencies = { repository, issuer, channelOpen: () => false };
  assert.equal(await dispatchNextPendingCte("org", dependencies), "closed");
  assert.equal(await resolveStalledCteDispatch("org", dependencies), "closed");
  assert.deepEqual(calls, []);
});

test("T-09 timeout preserva tentativa e lookup de aceite evita novo envio", async () => {
  const trace: string[] = [];
  const document = { tenantId: "org", documentId: "cte-1", processId: "process-1", generation: 1 };
  const repository: CteDispatchRepository = {
    async claimPending() { return document; },
    async claimStalled() { return { ...document, generation: 2 }; },
    async markSent() { trace.push("sent"); return true; },
    async markUnknown() { trace.push("unknown"); return true; },
    async markAccepted(_claim, externalId) { trace.push(`accepted:${externalId}`); return true; },
    async markRejected() { trace.push("rejected"); return true; },
  };
  let stableKey: string | undefined;
  const issuer: CTeIssuerPort = {
    async issue(request) {
      trace.push("issue");
      stableKey = request.stableKey;
      throw new Error("timeout after sending");
    },
    async lookup(key) {
      trace.push("lookup");
      assert.equal(key, stableKey);
      return { kind: "accepted", externalId: "reference-1" };
    },
  };
  const dependencies = { repository, issuer, channelOpen: () => true };

  assert.equal(await dispatchNextPendingCte("org", dependencies), "unknown");
  assert.equal(await resolveStalledCteDispatch("org", dependencies), "accepted");
  assert.deepEqual(trace, ["sent", "issue", "unknown", "lookup", "accepted:reference-1"]);
});
