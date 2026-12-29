import assert from "node:assert/strict";
import test from "node:test";

import * as service from "../src/modules/platform/platform-payout-share.service.js";

const tenantId = "d8916832-258b-4a9a-83ef-6b28de7cbcd1";
const updatedAt = new Date("2027-01-08T12:00:00.000Z");
const archived = {
  id: "12d22d25-d90e-45c9-90b9-07bf8b8d7eb8",
  rate_percent: "2.500000",
  status: "ARCHIVED",
  version: 1,
  effective_from: updatedAt,
  contract_approved_at: updatedAt,
  updated_at: updatedAt,
  approval_reference: "entrada privada",
  reason: "motivo interno",
};
const active = {
  ...archived,
  id: "42c0b5c1-fd05-42da-b604-08bb0af11343",
  rate_percent: "0.000000",
  status: "ACTIVE",
  version: 2,
  contract_approved_at: null,
};
const activeDto = {
  id: active.id,
  rate_percent: "0.000000",
  status: "ACTIVE",
  version: 2,
  effective_from: updatedAt.toISOString(),
  contract_approved_at: null,
  contract_approval_present: false,
  updated_at: updatedAt.toISOString(),
};

test("CA-F2-07: leitura vigente distingue taxa zero de ausência e usa o DTO público", async () => {
  const repository: service.PlatformPayoutShareReadRepository = {
    async findActive(id) {
      assert.equal(id, tenantId);
      return active;
    },
    async listVersions() {
      throw new Error("A consulta de vigência não lê o histórico.");
    },
  };
  assert.deepEqual(await service.getActivePlatformPayoutShare(repository, tenantId.toUpperCase()), activeDto);
  assert.equal(await service.getActivePlatformPayoutShare({ ...repository, findActive: async () => null }, tenantId), null);
});

test("CA-F2-07: histórico conserva a ordem do repositório e publica somente os campos permitidos", async () => {
  const repository: service.PlatformPayoutShareReadRepository = {
    async findActive() {
      throw new Error("A consulta de histórico não consulta somente a vigente.");
    },
    async listVersions(id) {
      assert.equal(id, tenantId);
      return [active, archived];
    },
  };
  assert.deepEqual(await service.listPlatformPayoutShareVersions(repository, tenantId.toUpperCase()), [
    activeDto,
    {
      ...activeDto,
      id: archived.id,
      rate_percent: "2.500000",
      status: "ARCHIVED",
      version: 1,
      contract_approved_at: updatedAt.toISOString(),
      contract_approval_present: true,
    },
  ]);
  assert.deepEqual(await service.listPlatformPayoutShareVersions({ ...repository, listVersions: async () => [] }, tenantId), []);
});

test("CA-F2-07: organização inexistente recebe a mesma recusa nas duas leituras", async () => {
  const repository: service.PlatformPayoutShareReadRepository = {
    findActive: async () => undefined,
    listVersions: async () => undefined,
  };
  const notFound = { statusCode: 404, reason: "org_not_found" };
  await assert.rejects(service.getActivePlatformPayoutShare(repository, tenantId), notFound);
  await assert.rejects(service.listPlatformPayoutShareVersions(repository, tenantId), notFound);
});
