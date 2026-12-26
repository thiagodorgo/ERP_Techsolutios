import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createLegacyReconciliationRouter } from "../src/modules/legacy-import/reconciliation.routes.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";

const batch = "00000000-0000-4000-8000-000000000001";
const tenant = "00000000-0000-4000-8000-000000000002";
const actor = "00000000-0000-4000-8000-000000000003";
const date = new Date(0);

function row(version: string, dimension: string, hash = version) {
  return {
    id: batch, tenant_id: tenant, import_batch_id: batch, report_version: version, dimension,
    status: "ok", result: { dimension }, integrity_sha256: hash, generated_by: null,
    created_at: date, updated_at: date,
  };
}

test("T-R-11 e T-R-13: rota de geração autoriza duas chaves e GET seleciona a versão", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const rows = [
    ...["counts", "money", "fiscal", "media", "parity"].map((dimension) => row("legacy_reconciliation@1", dimension)),
    row("m10_parity@1", "map_integrity"),
    row("m10_parity@1", "field_parity"),
  ];
  const repository: LegacyReconciliationRepository = { async save() {}, async list() { return rows; } };
  const service = new LegacyReconciliationService(repository, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } as never);
  let generated = 0;
  const app = express();
  app.use(express.json());
  app.use(createLegacyReconciliationRouter(async () => service, async () => ({
    async generate() {
      generated += 1;
      return {
        reportVersion: "m10_parity@1", status: { map_integrity: "ok", field_parity: "ok" },
        integritySha256: "hash", generatedAt: date.toISOString(),
      };
    },
  })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/batches/${batch}/reconciliation`;
  const headers = (permissions: string) => ({
    "x-tenant-id": tenant, "x-user-id": actor, "x-role": "tenant_admin", "x-permissions": permissions,
  });
  const post = (permissions: string) => fetch(`${url}/m10`, { method: "POST", headers: headers(permissions) });
  const get = (query = "") => fetch(url + query, { headers: headers("legacy_import:read,legacy_import:read_reconciliation") });
  try {
    assert.equal((await post("legacy_import:read_reconciliation")).status, 403);
    assert.equal((await post("legacy_import:write")).status, 403);
    assert.equal(generated, 0);
    assert.equal((await post("legacy_import:write,legacy_import:read_reconciliation")).status, 201);
    assert.equal(generated, 1);
    const old = await get();
    assert.equal(old.status, 200);
    assert.equal((await old.json()).data.version, "legacy_reconciliation@1");
    const selected = await get("?version=m10_parity%401");
    assert.equal(selected.status, 200);
    assert.equal((await selected.json()).data.version, "m10_parity@1");
    assert.equal((await get("?version=x")).status, 400);
    rows.splice(0, 5);
    const fallback = await get();
    assert.equal(fallback.status, 200);
    assert.equal((await fallback.json()).data.version, "m10_parity@1");
    assert.equal((await get("?version=legacy_reconciliation%401")).status, 404);
    rows[0] = row("m10_parity@1", "map_integrity", "inconsistent");
    assert.equal((await get()).status, 409);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
