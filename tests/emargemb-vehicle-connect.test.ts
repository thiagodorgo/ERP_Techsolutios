import assert from "node:assert/strict";
import test from "node:test";

import {
  confirmVehicleConnectAccount,
  nextVehicleConnectSnapshot,
  resolveVehicleConnectIssuance,
  type VehicleConnectAccountObservation,
  type VehicleConnectSnapshot,
} from "../src/modules/impound-payments/vehicle-connect.service.js";

const scope = { tenantId: "empresa", environment: "test" } as const;
const observation: VehicleConnectAccountObservation = {
  ...scope,
  accountId: "acct_empresa",
  ownershipConfirmed: true,
  country: "BR",
  currency: "brl",
  chargesEnabled: true,
  payoutsEnabled: true,
  requirementsPending: false,
  methods: ["pix", "credit"],
};
const snapshot: VehicleConnectSnapshot = {
  ...scope,
  version: 3,
  accountId: observation.accountId,
  status: "confirmed",
  capableMethods: ["pix", "credit"],
  enabledMethods: ["pix"],
  enabled: true,
  credentialVersion: "version-current",
};

test("T-6 · titular incompleto não confirma vínculo", () => {
  assert.equal(confirmVehicleConnectAccount(scope, observation)?.accountId, observation.accountId);
  assert.equal(confirmVehicleConnectAccount(scope, { ...observation, payoutsEnabled: false }), null);
  assert.equal(confirmVehicleConnectAccount(scope, { ...observation, ownershipConfirmed: false }), null);
  assert.equal(confirmVehicleConnectAccount(scope, { ...observation, environment: "live" }), null);
  assert.equal(confirmVehicleConnectAccount(scope, { ...observation, requirementsPending: true }), null);
});

test("T-6 · sem chave, vínculo confirmado ou ligação explícita, nenhum despacho", async () => {
  let dispatches = 0;
  const request = async (eligibility: Parameters<typeof resolveVehicleConnectIssuance>[0]) => {
    if (resolveVehicleConnectIssuance(eligibility)) dispatches++;
  };
  const ready = {
    ...scope,
    method: "pix",
    platformEnabled: true,
    credentialVersion: "version-current",
    snapshot,
  } as const;
  await request({ ...ready, platformEnabled: false });
  await request({ ...ready, snapshot: null });
  await request({ ...ready, credentialVersion: null });
  await request({ ...ready, credentialVersion: "version-replaced" });
  await request({ ...ready, snapshot: { ...snapshot, enabled: false } });
  await request({ ...ready, snapshot: { ...snapshot, status: "revoked" } });
  await request({ ...ready, method: "credit" });
  assert.equal(dispatches, 0);
  await request(ready);
  assert.equal(dispatches, 1);
});

test("T-6 · histórico preserva a revisão anterior e troca de credencial corta novas emissões", () => {
  const first = nextVehicleConnectSnapshot(scope, null, {
    kind: "confirm", expectedVersion: 0, actorUserId: null, observation, credentialVersion: "v1",
  });
  assert.deepEqual([first.version, first.enabled, first.enabledMethods], [1, false, []]);
  const enable = {
    kind: "enable" as const, expectedVersion: 1, actorUserId: "gestor",
    credentialVersion: "v1", platformEnabled: true, homologatedMethods: ["pix"] as const, methods: ["pix"] as const,
  };
  assert.throws(
    () => nextVehicleConnectSnapshot(scope, first, { ...enable, methods: ["credit"] }),
    { code: "activation_blocked" },
  );
  const enabled = nextVehicleConnectSnapshot(scope, first, enable);
  const updated = nextVehicleConnectSnapshot(scope, enabled, {
    kind: "confirm", expectedVersion: 2, actorUserId: null, observation, credentialVersion: "v2",
  });
  assert.deepEqual([enabled.version, enabled.enabled, enabled.enabledMethods], [2, true, ["pix"]]);
  assert.deepEqual([updated.version, updated.enabled, updated.enabledMethods], [3, false, []]);
  const revoked = nextVehicleConnectSnapshot(scope, updated, { kind: "revoke", expectedVersion: 3, actorUserId: null });
  assert.deepEqual([revoked.version, revoked.status, revoked.capableMethods], [4, "revoked", []]);
  assert.throws(
    () => nextVehicleConnectSnapshot(scope, revoked, { ...enable, expectedVersion: 3 }),
    { code: "binding_changed" },
  );
});
