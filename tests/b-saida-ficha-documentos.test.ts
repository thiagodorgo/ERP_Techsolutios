import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { resetAttachmentRuntimeForTests } from "../src/modules/attachments/attachment.service.js";
import { resetChargeRuntimeForTests, getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { toImpoundProcessDetailDto } from "../src/modules/impound/impound.dto.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests, type ImpoundService } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext, ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { authorizedExit, judicialMandado } from "./helpers/exit-authorization.js";

// Saída do veículo — a ficha é quem diz quais documentos desta passagem dá para escolher e o que já foi gravado, pelas
// permissões REAIS de cada perfil. A leitura do acervo de anexos (documento pessoal) continua com a guarda dupla.

type Role = keyof typeof ROLE_PERMISSIONS;
const has = (role: Role, permission: string) => (ROLE_PERMISSIONS[role] as readonly string[]).includes(permission);
const canOther = (role: Role) => has(role, "impound:transition") && has(role, "release:approve");
const canJudicial = (role: Role) => has(role, "impound:transition") && has(role, "release:process");
const actorOf = (tenantId: string, role: Role) =>
  ({ tenantId, userId: randomUUID(), roles: [role], permissions: ROLE_PERMISSIONS[role] }) as unknown as ImpoundActorContext;

function world() {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetAttachmentRuntimeForTests();
  const tenantId = randomUUID();
  const service = createMemoryImpoundService();
  const repo = getMemoryImpoundRepositoryForTests();
  const now = new Date();
  const vehicle = (): string => {
    const process: ImpoundProcess = {
      id: randomUUID(), tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY", originAuthority: "Órgão",
      yardId: randomUUID(), enteredAt: new Date(now.getTime() - 60_000), custodySeqHead: 0, createdAt: now, updatedAt: now,
    };
    repo.seedProcessForTests(process);
    return process.id;
  };
  return { tenantId, service, vehicle };
}

const view = async (service: ImpoundService, actor: ImpoundActorContext, processId: string) =>
  toImpoundProcessDetailDto(await service.getDetail(actor, processId), { chargingRead: (actor.permissions as readonly string[]).includes("charging:read") }) as {
    exitDocuments?: ReadonlyArray<{ id: string; documentType: string; uploadedAt: string }>;
    exitAct?: { document: { id: string } | null; debtOpenAmount?: string | null; exitAt: string };
  };

test("quem registra a saída vê os documentos desta passagem; quem não registra não vê o campo", async () => {
  const registering = (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((role) => has(role, "impound:read") && (canOther(role) || canJudicial(role)));
  const reading = (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((role) => has(role, "impound:read") && !canOther(role) && !canJudicial(role));
  assert.ok(registering.includes("manager") && registering.includes("legacy_yard_operator"), registering.join());
  assert.ok(reading.length > 0, "há perfil que só lê");
  for (const role of registering) {
    const w = world();
    const processId = w.vehicle();
    const actor = actorOf(w.tenantId, role);
    const other = w.vehicle();
    await authorizedExit(actor, other);
    assert.deepEqual((await view(w.service, actor, processId)).exitDocuments, [], `${role}: sem documento é lista vazia`);
    const { document_id } = await authorizedExit(actor, processId);
    const listed = (await view(w.service, actor, processId)).exitDocuments!;
    assert.deepEqual(listed.map((item) => [item.id, item.documentType]), [[document_id, "oficio"]], `${role}: só o desta passagem`);
  }
  for (const role of reading) {
    const w = world();
    const processId = w.vehicle();
    await authorizedExit(actorOf(w.tenantId, "manager"), processId);
    assert.equal("exitDocuments" in (await view(w.service, actorOf(w.tenantId, role), processId)), false, `${role}: campo ausente`);
  }
});

test("pátio fora do alcance continua recusado", async () => {
  const w = world();
  const processId = w.vehicle();
  const actor = actorOf(w.tenantId, "manager");
  await authorizedExit(actor, processId);
  (w.service as unknown as { resolveScope: () => Promise<unknown> }).resolveScope = async () =>
    ({ organizationWide: false, branchIds: new Set(), yardIds: new Set([randomUUID()]), teamIds: new Set(), authorityIds: new Set() });
  await assert.rejects(w.service.getDetail(actor, processId), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
});

test("a ficha reaberta traz o ato gravado: documento, data e débito só para quem vê cobrança", async () => {
  for (const kind of ["OTHER_DESTINATION", "JUDICIAL"] as const) {
    const w = world();
    const processId = w.vehicle();
    const actor = actorOf(w.tenantId, "manager");
    await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId: w.tenantId, processId, kind: "ADDITIONAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
    const exitAt = new Date().toISOString();
    let documentId: string;
    if (kind === "JUDICIAL") {
      documentId = (await judicialMandado(actor, processId)).document_id;
      await w.service.exitByCourtOrder(actor, processId, {
        court_case_number: "0001", court_name: "1ª Vara", officer_name: "Oficial de teste", officer_functional_id: "M1", order_reference: "Mandado 1", document_id: documentId, exit_at: exitAt,
      });
    } else {
      const body = await authorizedExit(actor, processId);
      documentId = body.document_id;
      await w.service.exitToOtherDestination(actor, processId, { ...body, destination_type: "OTHER", exit_at: exitAt, reason: "Saída" });
    }
    const act = (await view(w.service, actor, processId)).exitAct!;
    assert.equal(act.document?.id, documentId, kind);
    assert.equal(act.exitAt, exitAt, kind);
    assert.equal(act.debtOpenAmount, "150.00", kind);
    const blind = { ...actor, permissions: (actor.permissions as readonly string[]).filter((permission) => permission !== "charging:read") } as unknown as ImpoundActorContext;
    assert.equal("debtOpenAmount" in (await view(w.service, blind, processId)).exitAct!, false, `${kind}: campo ausente, nunca zero`);
    const onlyRead = { ...actor, permissions: ["impound:read"] } as unknown as ImpoundActorContext;
    assert.equal("exitAct" in (await view(w.service, onlyRead, processId)), false, `${kind}: quem só lê não recebe o ato`);
  }
});
