// B-LEG-IMPRESSOS-F2d (P-F2-1 = A) — o título do termo segue o "modelo do termo" do emitente (filial do pátio ou, sem
// filial, o próprio pátio). HTTP real do app em memória: o modelo muda pela rota de cadastro e o termo é relido.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { TERM_TEMPLATES } from "../src/modules/branches/branch.types.js";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const ORG_A = "00000000-0000-4000-8000-000000000001";
const ORG_B = "00000000-0000-4000-8000-000000000002";
type Row = { tenantId: string; processId: string; yardId: string; branchId: string };

let server: Server;
let baseUrl: string;
let a: Row;
let semFilial: Row;
let b: Row;
const users = new Map<string, string>();

async function call(method: string, path: string, body?: unknown, tenantId = ORG_A, role: Role = "tenant_admin") {
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": users.get(`${tenantId}:${role}`)!, "x-role": role },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}
const patch = async (path: string, body: unknown, tenantId = ORG_A) => {
  const got = await call("PATCH", path, body, tenantId);
  assert.equal(got.status, 200, JSON.stringify(got.body));
  return got.body.data;
};
const titleOf = async (row: Row) => {
  const got = await call("GET", `/impound-processes/${row.processId}/release/term`, undefined, row.tenantId, "manager");
  assert.equal(got.status, 200, JSON.stringify(got.body));
  return got.body.data.titleVariant as string;
};
const branchTemplate = async (row: Row) => (await call("GET", `/branches/${row.branchId}`, undefined, row.tenantId)).body.data.termTemplate;
const yardTemplate = async (row: Row) => (await call("GET", `/yards/${row.yardId}`, undefined, row.tenantId)).body.data.termTemplate;

before(async () => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, branches, yards, impounds, releases] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/release/release.service.js"),
  ]);
  branches.resetBranchRuntimeForTests();
  impounds.resetImpoundRuntimeForTests();
  releases.resetReleaseRuntimeForTests();
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  for (const [index, id] of [ORG_A, ORG_B].entries()) {
    store.saveTenant({ id, name: `Organização fictícia ${index}`, status: "active", modules: ["dashboard", "patios"], createdAt: new Date("2026-01-01T00:00:00.000Z") });
    for (const role of ["tenant_admin", "manager", "auditor"] as Role[]) {
      users.set(`${id}:${role}`, core.createUser({ tenantId: id, name: `Usuário ${role}`, email: `${role}-${index}@example.test`, roles: [role] }).id);
    }
  }
  const branchRepo = branches.getMemoryBranchRepositoryForTests();
  const yardRepo = yards.getMemoryYardRepositoryForTests();
  const impoundRepo = impounds.getMemoryImpoundRepositoryForTests();
  const releaseRepo = releases.getMemoryReleaseRepositoryForTests();
  const makeRow = async (tenantId: string, tag: string, withBranch: boolean): Promise<Row> => {
    // Sem `termTemplate`: linha que ninguém marcou nasce com o termo comum.
    const branch = withBranch ? await branchRepo.create({ tenantId, name: `Filial ${tag}`, code: `BR-${tag}`, kind: "FILIAL", status: "active" } as never) : undefined;
    const yard = await yardRepo.createYard({ tenantId, branchId: branch?.id, name: `Pátio ${tag}`, address: `Rua ${tag}, 10`, timezone: "America/Sao_Paulo" } as never);
    const process = await impoundRepo.createProcess({ tenantId, profileId: randomUUID(), yardId: yard.id, vehicleUnidentified: false, vehiclePlate: `AAA${tag}001`, openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: new Date("2026-01-02T02:00:00.000Z") } } as never);
    for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
      await impoundRepo.applyTransition({ tenantId, processId: process.id, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: new Date("2026-01-02T02:30:00.000Z") } });
    }
    await releaseRepo.startReleaseAtomic({ tenantId, processId: process.id, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: new Date("2026-01-03T12:00:00.000Z"), chargeBasis: { expectedDailyCount: 0, enteredAt: process.enteredAt ?? null, frozenAt: null } });
    return { tenantId, processId: process.id, yardId: yard.id, branchId: branch?.id ?? "" };
  };
  a = await makeRow(ORG_A, "A", true);
  semFilial = await makeRow(ORG_A, "S", false);
  b = await makeRow(ORG_B, "B", true);
  server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => { if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); });

test("T-F2d-01: o modelo da filial, mudado no cadastro, muda o título do termo e volta", async () => {
  assert.equal(await titleOf(a), "DEFAULT");
  assert.equal((await patch(`/branches/${a.branchId}`, { termTemplate: "PRF" })).termTemplate, "PRF");
  assert.equal(await titleOf(a), "PRF");
  await patch(`/branches/${a.branchId}`, { term_template: "DEFAULT" });
  assert.equal(await titleOf(a), "DEFAULT");
});

test("T-F2d-02: sem filial vale o pátio; com filial vale a filial, para os dois lados", async () => {
  assert.equal(await titleOf(semFilial), "DEFAULT");
  assert.equal((await patch(`/yards/${semFilial.yardId}`, { termTemplate: "PRF" })).termTemplate, "PRF");
  assert.equal(await titleOf(semFilial), "PRF");
  await patch(`/yards/${semFilial.yardId}`, { term_template: "DEFAULT" });

  await patch(`/yards/${a.yardId}`, { term_template: "PRF" });
  assert.equal(await titleOf(a), "DEFAULT", "filial comum e pátio PRF: vale a filial");
  await patch(`/yards/${a.yardId}`, { term_template: "DEFAULT" });
  await patch(`/branches/${a.branchId}`, { termTemplate: "PRF" });
  assert.equal(await titleOf(a), "PRF", "filial PRF e pátio comum: vale a filial");
  await patch(`/branches/${a.branchId}`, { termTemplate: "DEFAULT" });
});

test("T-F2d-03: fora da lista é recusado sem gravar; ausente mantém; o cadastro devolve o campo", async () => {
  await patch(`/branches/${a.branchId}`, { termTemplate: "PRF" });
  await patch(`/yards/${a.yardId}`, { termTemplate: "PRF" });
  for (const value of ["XYZ", "prf", "", null, 2]) {
    for (const field of ["termTemplate", "term_template"]) {
      const branch = await call("PATCH", `/branches/${a.branchId}`, { name: "Não grava", [field]: value });
      assert.equal(branch.status, 422, `filial ${field}=${JSON.stringify(value)}`);
      const yard = await call("PATCH", `/yards/${a.yardId}`, { name: "Não grava", [field]: value });
      assert.equal(yard.status, 422, `pátio ${field}=${JSON.stringify(value)}`);
    }
  }
  const branch = (await call("GET", `/branches/${a.branchId}`)).body.data;
  const yard = (await call("GET", `/yards/${a.yardId}`)).body.data;
  assert.deepEqual([branch.name, branch.termTemplate, yard.name, yard.termTemplate], ["Filial A", "PRF", "Pátio A", "PRF"]);

  assert.equal((await patch(`/branches/${a.branchId}`, { name: "Filial A2" })).termTemplate, "PRF", "edição sem o campo mantém");
  assert.equal((await patch(`/yards/${a.yardId}`, { name: "Pátio A2" })).termTemplate, "PRF", "edição sem o campo mantém");
  const listed = (await call("GET", "/branches?limit=100")).body.items as Array<{ id: string; termTemplate: string }>;
  assert.equal(listed.find((item) => item.id === a.branchId)?.termTemplate, "PRF");

  const nova = { name: "Setor novo", code: "SET-NOVO", kind: "SETOR", parentBranchId: a.branchId };
  const created = await call("POST", "/branches", nova);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.termTemplate, "DEFAULT", "criação sem o campo");
  assert.equal((await call("POST", "/branches", { ...nova, code: "SET-X", termTemplate: "XYZ" })).status, 422);
  const prf = await call("POST", "/branches", { ...nova, code: "SET-PRF", termTemplate: "PRF" });
  assert.equal(prf.body.data.termTemplate, "PRF");

  await patch(`/branches/${a.branchId}`, { termTemplate: "DEFAULT" });
  await patch(`/yards/${a.yardId}`, { termTemplate: "DEFAULT" });
});

test("T-F2d-04: só quem edita filial e pátio muda o modelo; a lista é fechada", async () => {
  assert.deepEqual([...TERM_TEMPLATES], ["DEFAULT", "PRF"]);
  assert.equal(ROLE_PERMISSIONS.auditor.some((p) => p === "branches:update" || p === "yard:update"), false);
  assert.equal((await call("PATCH", `/branches/${a.branchId}`, { termTemplate: "PRF" }, ORG_A, "auditor")).status, 403);
  assert.equal((await call("PATCH", `/yards/${a.yardId}`, { termTemplate: "PRF" }, ORG_A, "auditor")).status, 403);
  assert.deepEqual([await branchTemplate(a), await yardTemplate(a)], ["DEFAULT", "DEFAULT"]);
});

test("T-F2d-05: marcar a filial de uma organização não muda o termo da outra", async () => {
  await patch(`/branches/${b.branchId}`, { termTemplate: "PRF" }, ORG_B);
  assert.equal(await titleOf(b), "PRF");
  assert.equal(await titleOf(a), "DEFAULT");
  const cross = await call("PATCH", `/branches/${a.branchId}`, { termTemplate: "PRF" }, ORG_B);
  assert.equal(cross.status, 404);
  assert.equal(await branchTemplate(a), "DEFAULT");
});
