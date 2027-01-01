import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp } from "../src/app.js";
import { getMemoryChargeCommentListForTerm, resetChargeCommentsForTests } from "../src/modules/charging/charge.comments.js";
import { createChargeServiceWithResolver, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryFiscalDocumentRepositoryForTests, resetFiscalDocumentRuntimeForTests } from "../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const path = (id: string) => `/api/v1/impound-processes/${id}/charge-comments`;
const read = ["charging:read", "screen:impound_charges"];
const create = ["charging:create", "screen:impound_charges"];

test("T-39/T-40: rota cria, lista, filtra, isola organização, valida encargo, RBAC e DTO", async (t) => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetChargeCommentsForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenants = ["A", "B", "C"].map((name) => core.createTenant({ name: `Organização ${name}`, modules: ["dashboard"] }));
  const [a, b, c] = tenants.map((tenant) => tenant!.id);
  const author = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const processA = await seedProcess(a!, "5555555555554444");
  const processA2 = await seedProcess(a!);
  const processB = await seedProcess(b!);
  await seedProcess(c!);
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = (tenantId: string, permissions: string[], userId = author, role = "tenant_admin") => ({
    "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId,
    "x-role": role, "x-permissions": permissions.join(","),
  });
  async function call(method: string, uri: string, tenantId: string, permissions: string[], body?: unknown, role = "tenant_admin") {
    const response = await fetch(`${base}${uri}`, { method, headers: headers(tenantId, permissions, author, role), body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  }
  try {
    const missing = await call("POST", path(processA.id), a!, create, { alert: true });
    assert.equal(missing.status, 400); assert.equal(missing.body.error.reason, "required_field");
    const tooLong = await call("POST", path(processA.id), a!, create, { body: "x".repeat(2001) });
    assert.equal(tooLong.status, 400); assert.equal(tooLong.body.error.reason, "field_too_long");
    const deniedWrite = await call("POST", path(processA.id), a!, read, { body: "não grava" });
    assert.equal(deniedWrite.status, 403); assert.equal(deniedWrite.body.error.reason, "permission_required");
    const deniedRead = await call("GET", path(processA.id), a!, create);
    assert.equal(deniedRead.status, 403);
    const noScreen = await call("POST", path(processA.id), a!, ["charging:create"], { body: "não grava" });
    assert.equal(noScreen.status, 403);
    const foreignWrite = await call("POST", path(processB.id), a!, create, { body: "não grava" });
    assert.equal(foreignWrite.status, 404); assert.equal(foreignWrite.body.error.reason, "process_not_found");
    const foreignRead = await call("GET", path(processB.id), a!, read);
    assert.equal(foreignRead.status, 404);
    const created = await call("POST", path(processA.id), a!, create, { body: "  alerta de cobrança  ", alert: true, tenant_id: b });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(Object.keys(created.body.data).sort(), ["alert", "authorName", "body", "chargeId", "createdAt", "id", "processId"].sort());
    assert.equal(created.body.data.body, "alerta de cobrança");
    assert.equal(created.body.data.alert, true);
    assert.equal(created.body.data.processId, processA.id);
    assert.equal(JSON.stringify(created.body).includes(b!), false);
    const charge = await createChargeServiceWithResolver(async () => undefined).createManual(
      { tenantId: a!, userId: author, roles: ["manager"], permissions: ["charging:create"] },
      processA2.id, { kind: "ADDITIONAL", unitAmount: "1.00" });
    const mismatch = await call("POST", path(processA.id), a!, create, { body: "errado", chargeId: charge.id });
    assert.equal(mismatch.status, 422); assert.equal(mismatch.body.error.reason, "comment_charge_mismatch");
    const withCharge = await call("POST", path(processA2.id), a!, create, { body: "vinculado", chargeId: charge.id });
    assert.equal(withCharge.status, 201, JSON.stringify(withCharge.body));
    const filtered = await call("GET", `${path(processA2.id)}?chargeId=${charge.id}`, a!, read);
    assert.equal(filtered.status, 200); assert.deepEqual(filtered.body.data.map((item: any) => item.id), [withCharge.body.data.id]);
    const list = await call("GET", path(processA.id), a!, read);
    assert.equal(list.status, 200); assert.deepEqual(list.body.data.map((item: any) => item.id), [created.body.data.id]);
    const invalid = await call("GET", `${path(processA.id)}?chargeId=bad`, a!, read);
    assert.equal(invalid.status, 400); assert.equal(invalid.body.error.reason, "invalid_uuid");
    const masked = await call("POST", path(processA.id), a!, create, { body: "Pagamento 4111 1111 1111 1111" });
    assert.equal(masked.status, 201);
    assert.equal(masked.body.data.body, "Pagamento **** **** **** 1111");
    const persisted = await getMemoryChargeCommentListForTerm()(a!, processA.id);
    assert.equal(persisted.find((item) => item.id === masked.body.data.id)?.body, "Pagamento **** **** **** 1111");
    const maskedList = await call("GET", path(processA.id), a!, read);
    assert.equal(maskedList.body.data.find((item: any) => item.id === masked.body.data.id)?.body, "Pagamento **** **** **** 1111");
    for (const [text, expected] of [["4111\n1111\n1111\n1111", "****\n****\n****\n1111"], ["11 4111\u00a01111\u20141111/1111", "11 ****\u00a0****\u2014****/1111"],
      ["Processo 0001234-56.2026.8.26.0100", "Processo 0001234-56.2026.8.26.0100"]] as const) {
      const sent = await call("POST", path(processA.id), a!, create, { body: text });
      assert.equal(sent.status, 201);
      assert.equal(sent.body.data.body, expected);
      assert.equal((await getMemoryChargeCommentListForTerm()(a!, processA.id)).find((item) => item.id === sent.body.data.id)?.body, expected);
    }
    const own = await call("POST", path(processA.id), a!, create, { body: "5555555555554444" });
    assert.equal(own.status, 201);
    assert.equal(own.body.data.body, "5555555555554444");
    const otherProcess = await call("POST", path(processA2.id), a!, create, { body: "5555555555554444" });
    assert.equal(otherProcess.status, 201);
    assert.equal(otherProcess.body.data.body, "************4444");
    const ownList = await call("GET", path(processA.id), a!, read);
    assert.equal(ownList.body.data.find((item: any) => item.id === own.body.data.id)?.body, "5555555555554444");
    for (const role of ["tenant_admin", "manager"]) {
      assert.equal((await call("GET", path(processA.id), a!, read, undefined, role)).status, 200, `${role} can read`);
    }
    for (const role of ["tenant_admin", "manager"]) {
      assert.equal((await call("POST", path(processA.id), a!, create, { body: `nota ${role}` }, role)).status, 201, `${role} can create`);
    }
    for (const role of ["operator", "auditor", "field_technician", "finance", "inventory", "support"]) {
      const permissions = ["operator", "auditor", "field_technician"].includes(role) ? read : [];
      assert.equal((await call("POST", path(processA.id), a!, permissions, { body: "não grava" }, role)).status, 403, `${role} cannot create`);
    }
    // D-DONO-0101-FINANCEIRO-CONSULTA-FICHA: o Financeiro lê a guia de débitos da ficha; continua sem gravar (laço acima).
    for (const role of ["operator", "auditor", "field_technician", "finance", "inventory", "support"]) {
      const permissions = ["operator", "auditor", "field_technician"].includes(role) ? read : [];
      assert.equal((await call("GET", path(processA.id), a!, permissions, undefined, role)).status, role === "finance" ? 200 : 403, `${role} read`);
    }
    assert.equal((await impound.findProcessById(a!, processB.id)), undefined);
    // A nota pertence ao processo e encargo reais; não é identificador fornecido pelo cliente.
    const noteNumber = "4000000000000000006";
    const fiscalId = randomUUID();
    const fiscal = getMemoryFiscalDocumentRepositoryForTests();
    fiscal.seedDocumentForTests({ id: fiscalId, tenantId: a!, processId: processA2.id, chargeId: charge.id,
      number: noteNumber } as FiscalDocument);
    assert.equal((await fiscal.findById(a!, fiscalId))?.number, noteNumber);
    const fiscalReads = [
      t.mock.method(fiscal, "loadProcessContext"),
      t.mock.method(fiscal, "findById"),
      t.mock.method(fiscal, "findByCharge"),
      t.mock.method(fiscal, "findLatestTerminalByCharge"),
      t.mock.method(fiscal, "listByProcessIds"),
      t.mock.method(fiscal, "listPaginated"),
    ];
    const ownNote = await call("POST", path(processA2.id), a!, create, { body: noteNumber, chargeId: charge.id });
    assert.equal(ownNote.status, 201);
    assert.equal(ownNote.body.data.body, "***************0006");
    const noteComments = await getMemoryChargeCommentListForTerm()(a!, processA2.id);
    assert.equal(noteComments.find((item) => item.id === ownNote.body.data.id)?.body, "***************0006");
    for (const read of fiscalReads) assert.equal(read.mock.callCount(), 0);

  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetChargeCommentsForTests(); resetChargeRuntimeForTests(); resetImpoundRuntimeForTests(); resetFiscalDocumentRuntimeForTests();
  }
});

async function seedProcess(tenantId: string, vehicleChassis?: string) {
  return getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
    unidentifiedReason: "Aguardando vistoria", completedAt: new Date(), actorId: undefined, vehicleChassis,
  });
}
