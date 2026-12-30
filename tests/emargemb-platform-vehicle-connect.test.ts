import assert from "node:assert/strict";
import test from "node:test";

import type {
  VehicleConnectAccountObservation,
  VehicleConnectBindingStore,
  VehicleConnectSnapshot,
} from "../src/modules/impound-payments/vehicle-connect.service.js";
import { nextVehicleConnectSnapshot } from "../src/modules/impound-payments/vehicle-connect.service.js";
import { createPlatformVehicleConnectService } from "../src/modules/platform/platform-vehicle-connect.service.js";

const scope = { tenantId: "empresa", environment: "test" } as const;
const date = new Date("2027-01-01T12:00:00Z");
const observation: VehicleConnectAccountObservation = {
  ...scope,
  accountId: "acct_TesteEmpresa",
  ownershipConfirmed: true,
  country: "BR",
  currency: "brl",
  chargesEnabled: true,
  payoutsEnabled: true,
  requirementsPending: false,
  methods: ["pix", "boleto"],
};
const draft = {
  id: "regra-1", version: 1, status: "DRAFT", rate_percent: "2.500000",
  effective_from: null, contract_approved_at: null, updated_at: date,
};
const active = { ...draft, status: "ACTIVE", effective_from: date, contract_approved_at: date };
const rates = { findActive: async () => active, listVersions: async () => [active] };

function memoryBindings(initial: VehicleConnectSnapshot | null): VehicleConnectBindingStore {
  let binding = initial;
  return {
    read: async () => binding,
    readVersion: async (_, version) => binding?.version === version ? binding : null,
    change: async (scope, change) => (binding = nextVehicleConnectSnapshot(scope, binding, change)),
  };
}

test("T-7 · percentual disponível sem chave e sem valor padrão", async () => {
  const service = createPlatformVehicleConnectService({
    bindings: memoryBindings(null),
    credentialMetadata: async () => null,
    isReleased: () => false,
  });
  const withoutRate = await service.read({ findActive: async () => null, listVersions: async () => [draft] }, scope);
  assert.equal(withoutRate.active_rate, null);
  assert.equal(withoutRate.rate_versions[0]?.rate_percent, "2.500000");
  assert.equal(withoutRate.credential, null);
  const configured = await service.read(rates, scope);
  assert.equal(configured.active_rate?.rate_percent, "2.500000");
  assert.equal(configured.active_rate?.contract_approval_present, true);
  assert.deepEqual(configured.methods.map(({ enabled }) => enabled), [false, false, false, false]);
  await assert.rejects(service.testConnection(scope, "gestor"), { reason: "vehicle_connect_held" });
});

test("T-7 · dublê confirma a conta e a leitura devolve apenas a máscara", async () => {
  const bindings = memoryBindings(nextVehicleConnectSnapshot(scope, null, {
    kind: "confirm", expectedVersion: 0, actorUserId: null, observation, credentialVersion: "antiga",
  }));
  const credential = { version: "metadado-interno", last4: "Ex42", installedAt: date };
  let probes = 0;
  const service = createPlatformVehicleConnectService({
    bindings,
    credentialMetadata: async () => credential,
    isReleased: () => false,
    probe: async (request) => {
      probes++;
      assert.deepEqual(request, { ...scope, accountId: observation.accountId, credentialVersion: credential.version });
      return observation;
    },
  });
  assert.deepEqual(await service.testConnection(scope, "gestor"), { ok: true, methods: ["pix", "boleto"] });
  const dto = await service.read(rates, scope);
  assert.equal(probes, 1);
  assert.deepEqual(dto.credential, { mask: "••••Ex42", installed_at: date.toISOString() });
  assert.equal(dto.binding?.verified_with_current_credential, true);
  assert.equal(JSON.stringify(dto).includes(credential.version), false);
  assert.equal(JSON.stringify(dto).includes(observation.accountId), false);
});
