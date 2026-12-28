import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before, beforeEach } from "node:test";

import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

// B-COMPROVANTE-DEPOIS-DA-SAIDA — depois da saída definitiva a ficha segue lendo a liberação (data) e o termo
// (comprovante). Rota real, em memória; no PostgreSQL: T-23 de tests/b-leg-m09-05b-revert-after-exit-db.test.ts.

const { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } = await import("../src/modules/impound/impound.service.js");
const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
const release = await import("../src/modules/release/release.service.js");

const ORG_A = "00000000-0000-4000-8000-000000000001";
const ORG_B = "00000000-0000-4000-8000-000000000002";
const EXIT = new Date("2026-06-20T18:00:00.000Z");
const PERMISSIONS: readonly string[] = ROLE_PERMISSIONS.manager;
/** Só este perfil tem a chave de revogar. */
const REVOKER: Role = "legacy_unit_manager";
const releases = () => release.getMemoryReleaseRepositoryForTests();
const impound = () => getMemoryImpoundRepositoryForTests();

type Reply = { readonly status: number; readonly text: string; readonly body: Record<string, any> };
type Seed = { readonly processId: string; readonly releaseId: string; readonly yardId: string };
let server: Server;
let baseUrl = "";
const users = new Map<string, string>();

async function call(method: "GET" | "POST", path: string, body?: unknown, tenantId = ORG_A, permissions: readonly string[] = PERMISSIONS, role: Role = "manager"): Promise<Reply> {
  const response = await fetch(`${baseUrl}/api/v1/impound-processes/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": users.get(`${tenantId}/${role}`)!, "x-role": role, "x-permissions": permissions.join(",") },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Record<string, any> };
}
const read = (id: string, tenantId?: string, permissions?: readonly string[]) => call("GET", `${id}/release`, undefined, tenantId, permissions);
const term = (id: string, tenantId?: string, permissions?: readonly string[]) => call("GET", `${id}/release/term`, undefined, tenantId, permissions);
const revoke = (id: string) =>
  call("POST", `${id}/release/revert`, { reason: "Documento falso", reference: "OF-9", client_action_id: randomUUID() }, ORG_A, ROLE_PERMISSIONS[REVOKER], REVOKER);
const gone = async (id: string, message: string) => {
  for (const reply of [await read(id), await term(id)]) assert.deepEqual([reply.status, reply.body.error?.reason], [404, "release_not_found"], message);
};

before(async () => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  for (const id of [ORG_A, ORG_B]) {
    store.saveTenant({ id, name: `Organização ${id.slice(-1)}`, status: "active", modules: ["dashboard", "patios"], createdAt: new Date() });
    for (const role of ["manager", REVOKER] as const) {
      users.set(`${id}/${role}`, core.createUser({ tenantId: id, name: "Pessoa", email: `${role}${id.slice(-1)}@example.test`, roles: [role] }).id);
    }
  }
  server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { if (server) await new Promise<void>((resolve) => server.close(() => resolve())); });
beforeEach(() => {
  resetImpoundRuntimeForTests();
  release.resetReleaseRuntimeForTests();
});

/** Veículo no pátio, com a entrada gravada. */
async function inYard(): Promise<{ processId: string; yardId: string }> {
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId: ORG_A, name: `Pátio ${randomUUID().slice(0, 6)}`, address: "Rua Um, 1", timezone: "America/Sao_Paulo" });
  const move = { payload: null, occurredAt: EXIT, actorId: undefined } as const;
  const process = await impound().createProcess({
    tenantId: ORG_A, vehicleUnidentified: false, vehiclePlate: "EXM2B05", yardId: yard.id, profileId: randomUUID(), originAuthority: "Autoridade",
    openingEvent: { type: "STATUS_CHANGE", ...move, payload: { from: null, to: "IN_REMOVAL", reason: null } },
  });
  await impound().applyTransition({ tenantId: ORG_A, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", ...move, payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null } } });
  await impound().applyTransition({ tenantId: ORG_A, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", ...move, payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null } } });
  return { processId: process.id, yardId: yard.id };
}

async function open(at: { processId: string; yardId: string }): Promise<Seed> {
  const view = await releases().startReleaseAtomic({
    tenantId: ORG_A, processId: at.processId, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: EXIT, chargeBasis: { expectedDailyCount: 0 } as never,
    recipientName: "Pessoa Que Retirou", recipientDocument: "39053344705", recipientPhone: "11987654321", recipientStreet: "Rua Um",
  } as never);
  await releases().approve({ tenantId: ORG_A, releaseId: view.release.id, authorityReference: "OF-1", actorId: randomUUID() });
  releases().seedAuthorityDecisionForTests(ORG_A, view.release.id, randomUUID());
  return { ...at, releaseId: view.release.id };
}

async function released(at?: { processId: string; yardId: string }, exit = EXIT): Promise<Seed> {
  const seed = await open(at ?? await inYard());
  await releases().consumeReleaseAtomic({
    tenantId: ORG_A, processId: seed.processId, releaseId: seed.releaseId, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "150.00",
    overAccruedDailyIds: [], eventPayload: {}, occurredAt: exit, chargeBasis: { expectedDailyCount: 0 } as never,
  });
  impound().seedReleaseForTests(seed.processId, exit);
  return seed;
}

test("depois da saída a ficha traz a data e o comprovante reabre quantas vezes for preciso", async () => {
  const seed = await released();
  for (const round of [1, 2]) {
    const view = await read(seed.processId);
    assert.equal(view.status, 200, view.text);
    assert.deepEqual([view.body.data.id, view.body.data.status, view.body.data.releasedAt], [seed.releaseId, "COMPLETED", EXIT.toISOString()], `leitura ${round}`);
    const printed = await term(seed.processId);
    assert.equal(printed.status, 200, printed.text);
    assert.deepEqual([printed.body.data.recipient.name, printed.body.data.amount.releasedAt], ["Pessoa Que Retirou", EXIT.toISOString()]);
  }
});

test("a permissão e a máscara são as de antes da saída", async () => {
  const seed = await released();
  const masked = PERMISSIONS.filter((key) => key !== "parties:read_personal" && key !== "charging:read");
  const view = await read(seed.processId, ORG_A, masked);
  assert.equal(view.status, 200);
  assert.equal(view.body.data.settledTotal, null, "sem ver valor");
  for (const raw of ["39053344705", "11987654321", "Pessoa Que Retirou"]) assert.ok(!view.text.includes(raw), raw);
  assert.ok(!(await term(seed.processId, ORG_A, masked)).text.includes("11987654321"));
  assert.equal((await term(seed.processId, ORG_A, PERMISSIONS.filter((key) => key !== "release:process"))).status, 403);
  assert.equal((await read(seed.processId, ORG_A, PERMISSIONS.filter((key) => key !== "impound:read"))).status, 403);
});

test("outra organização e pátio fora do alcance recebem 404, sem dado", async () => {
  const seed = await released();
  const other = await released();
  for (const reply of [await read(seed.processId, ORG_B), await term(seed.processId, ORG_B)]) {
    assert.deepEqual([reply.status, reply.body.error.reason], [404, "process_not_found"]);
  }
  release.setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: other.yardId }] } as never);
  for (const reply of [await read(seed.processId), await term(seed.processId)]) {
    assert.deepEqual([reply.status, reply.body.error.reason], [404, "process_not_found"]);
    assert.ok(!reply.text.includes("EXM2B05") && !reply.text.includes("Pessoa Que Retirou"));
  }
  assert.equal((await read(other.processId)).status, 200, "o pátio do alcance continua lendo");
});

test("nenhuma escrita passa a aceitar a liberação concluída", async () => {
  const seed = await released();
  const before = await releases().findReleaseById(ORG_A, seed.releaseId);
  const version = (await read(seed.processId)).body.data.version as string;
  const deadline = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const person = { recipient_name: "Outra", recipient_phone: "11987654321", recipient_street: "Rua Dois", recipient_number: "2", recipient_city: "Cidade", recipient_state: "SP" };
  const writes: readonly (readonly [string, Record<string, unknown>, number, string])[] = [
    ["release/start", person, 409, "invalid_transition"],
    ["release/recipient", { ...person, expected_version: version }, 404, "release_not_found"],
    ["release/checks", { code: "OWNER_ID", satisfied: true }, 404, "release_not_found"],
    ["release/approve", { authority_reference: "OF-2", document_id: randomUUID() }, 404, "release_not_found"],
    ["release/approve/undo", { reason: "Engano", approved_at: before!.authorityApprovedAt!.toISOString(), client_action_id: randomUUID() }, 409, "release_not_active"],
    ["release/transport", { transport_mode: "CONVENIADO", expected_version: version }, 409, "release_completed"],
    ["release/consume", { expected_version: version }, 404, "release_not_found"],
    ["release/for-repair/start", { repair_deadline: deadline }, 409, "invalid_transition"],
    ["release/for-repair/return", {}, 409, "invalid_transition"],
  ];
  const seen = [];
  for (const [path, body] of writes) {
    const reply = await call("POST", `${seed.processId}/${path}`, body);
    seen.push([path, reply.status, reply.body.error?.reason]);
  }
  assert.deepEqual(seen, writes.map(([path, , status, reason]) => [path, status, reason]));
  assert.deepEqual(await releases().findReleaseById(ORG_A, seed.releaseId), before, "a liberação concluída não muda");
  assert.equal(await releases().getActiveReleaseView(ORG_A, seed.processId), undefined, "autoridade, pagamento e documentos seguem sem liberação em curso");
});

test("saída revogada não oferece comprovante; a do outro veículo continua", async () => {
  const [seed, other] = [await released(), await released()];
  const revoked = await revoke(seed.processId);
  assert.equal(revoked.status, 200, revoked.text);
  await gone(seed.processId, "revogada depois da saída");
  assert.equal((await term(other.processId)).status, 200);
});

test("quitação estornada com o veículo no pátio: a saída anterior deixa de valer; saindo de novo, só a última", async () => {
  const first = await released();
  assert.equal((await read(first.processId)).status, 200);
  // O mesmo ato que o estorno com o veículo no pátio faz: o processo volta à custódia e a liberação antiga fica concluída.
  await impound().undoReleasedInYard({ tenantId: ORG_A, processId: first.processId, spotId: randomUUID(), actorId: randomUUID(), occurredAt: new Date() });
  assert.equal((await releases().findReleaseById(ORG_A, first.releaseId))?.status, "COMPLETED");
  await gone(first.processId, "veículo de volta ao pátio");

  const again = new Date("2026-06-22T18:00:00.000Z");
  const second = await released(first, again);
  assert.notEqual(second.releaseId, first.releaseId);
  const view = await read(first.processId);
  assert.deepEqual([view.body.data.id, view.body.data.releasedAt], [second.releaseId, again.toISOString()]);
  assert.equal((await term(first.processId)).body.data.amount.releasedAt, again.toISOString());

  assert.equal((await revoke(first.processId)).status, 200);
  await gone(first.processId, "a última foi revogada, e a anterior não toma o lugar dela");
});

test("revogada antes da saída e reparo com retorno não viram comprovante; a liberação em curso vale mais que a anterior", async () => {
  const at = await inYard();
  const first = await open(at);
  const revoked = await revoke(at.processId);
  assert.equal(revoked.status, 200, revoked.text);
  await gone(at.processId, "revogada antes da saída");

  const repair = await releases().startForRepairDossier({ tenantId: ORG_A, processId: at.processId, expectedStatus: "ACTIVE_CUSTODY", repairDeadline: new Date(Date.now() + 86_400_000), recipientName: "Oficina" } as never);
  await releases().approve({ tenantId: ORG_A, releaseId: repair.release.id, authorityReference: "OF-3", actorId: randomUUID() });
  await releases().exitForRepairAtomic({ tenantId: ORG_A, processId: at.processId, releaseId: repair.release.id, expectedFrom: "ACTIVE_CUSTODY", occurredAt: new Date() } as never);
  assert.equal((await read(at.processId)).body.data.id, repair.release.id, "fora para reparo: a liberação segue em curso");
  await releases().returnFromRepairAtomic({ tenantId: ORG_A, processId: at.processId, releaseId: repair.release.id, expectedFrom: "RELEASED_FOR_REPAIR", occurredAt: new Date() } as never);
  await gone(at.processId, "voltou do reparo");

  const current = await open(at);
  assert.notEqual(current.releaseId, first.releaseId);
  assert.equal((await read(at.processId)).body.data.id, current.releaseId);
});
