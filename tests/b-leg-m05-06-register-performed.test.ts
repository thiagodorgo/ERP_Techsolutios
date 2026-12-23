import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { buildNotificationEventPayload } from "../src/modules/impound/impound.notifications.repository.js";
import {
  createMemoryNotificationService,
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import { toRegisterPerformedDto } from "../src/modules/impound/impound.notifications.dto.js";
import type { NotificationActorContext, ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { ProfileScope } from "../src/modules/jurisdiction/jurisdiction.types.js";

const MS_PER_DAY = 86_400_000;
type ProfileShape = { scope: ProfileScope; ownerNotifDays: number; noticeEdictDay: number };

// R-1874 NG-05 — o ATO novo exige um leitor de escopo; aqui concedemos organização inteira (o isolamento entre
// pátios/organizações é provado no -db T-18). Ator SEM concessão é RECUSADO (fail-closed) — provado abaixo.
const ORG_WIDE_READER: UserAccessScopeReader = {
  async listByUserForTenant() {
    return [{ scope_type: "ORGANIZATION", branch_id: null, yard_id: null, team_id: null, jurisdiction_profile_id: null }];
  },
};

async function setup(): Promise<{ tenantId: string }> {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  return { tenantId: randomUUID() };
}

// Cria processo em RECEPÇÃO com entered_at=t0 (via openFromRemovalAtomic + transição) + injeta o perfil no repo.
async function makeProcess(tenantId: string, t0: Date, profile: ProfileShape, withEntry = true): Promise<string> {
  const profileId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
    actorId: undefined,
  });
  if (withEntry) {
    await impound.applyTransition({
      tenantId,
      processId: process.id,
      expectedFrom: "IN_REMOVAL",
      to: "RECEPTION",
      setEnteredAt: true,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
    });
  }
  getMemoryNotificationRepositoryForTests().setProfileForTests(tenantId, profileId, profile);
  return process.id;
}

function actor(tenantId: string): NotificationActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:notify"] };
}

const FEDERAL: ProfileShape = { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30 };

async function expectReason(fn: () => Promise<unknown>, statusCode: number, reason: string): Promise<void> {
  await assert.rejects(fn, (error: unknown) => {
    const e = error as { statusCode?: number; reason?: string };
    assert.equal(e.statusCode, statusCode, `statusCode esperado ${statusCode}, veio ${e.statusCode} (reason ${e.reason})`);
    assert.equal(e.reason, reason, `reason esperado ${reason}, veio ${e.reason}`);
    return true;
  });
}

// T-01 — registro antecipado cria OWNER_INITIAL ISSUED com fato, registro e ator; dueAt = marco do perfil.
test("T-01 register-performed cria OWNER_INITIAL ISSUED antes do marco com fato, registro e ator", async () => {
  const { tenantId } = await setup();
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const processId = await makeProcess(tenantId, t0, FEDERAL);
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  const who = actor(tenantId);
  const fact = new Date(Date.now() - 5 * MS_PER_DAY);
  const before = Date.now();
  const result = await svc.registerPerformed(who, processId, { channel: "POSTAL", issued_at: fact.toISOString(), ar_number: "AR123456" });
  assert.equal(result.kind, "OWNER_INITIAL");
  assert.equal(result.status, "ISSUED");
  assert.equal(result.channel, "POSTAL");
  assert.equal(result.issuedAt?.getTime(), fact.getTime(), "issued_at = o FATO informado");
  assert.equal(result.dueAt.getTime(), t0.getTime() + 10 * MS_PER_DAY, "dueAt = t0 + ownerNotifDays (marco do perfil)");
  assert.ok(result.createdAt.getTime() >= before, "createdAt = relógio do servidor (registro)");
  assert.equal(result.createdBy, who.userId, "created_by = ator autenticado");
  // A trilha mostra a emissão.
  const list = await svc.list(who, processId);
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "ISSUED");
});

// T-02 — o repositório efetivo recusa, isoladamente, todo kind diferente de OWNER_INITIAL (defesa em profundidade).
test("T-02 register-performed recusa todo kind diferente de OWNER_INITIAL sem escrita", async () => {
  const { tenantId } = await setup();
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const processId = await makeProcess(tenantId, t0, FEDERAL);
  const repo = getMemoryNotificationRepositoryForTests();
  const base = {
    tenantId,
    processId,
    notificationId: randomUUID(),
    dueAt: new Date(t0.getTime() + 10 * MS_PER_DAY),
    issuedAt: new Date(Date.now() - 5 * MS_PER_DAY),
    channel: "POSTAL" as const,
    proofType: "POSTAL" as const,
    actorId: randomUUID(),
    occurredAt: new Date(),
  };
  for (const kind of ["COMPLEMENTARY_EDICT", "AUCTION_EDICT", "REPAIR_PRESENTATION_OVERDUE"] as const) {
    await expectReason(() => repo.registerPerformed({ ...base, notificationId: randomUUID(), kind }), 400, "kind_not_allowed");
  }
  // Controle positivo: OWNER_INITIAL grava.
  const ok = await repo.registerPerformed({ ...base, kind: "OWNER_INITIAL" });
  assert.equal(ok.outcome, "created");
});

// T-03 — fato antes do recolhimento / no futuro / sem entered_at / prazo <=0 ⇒ 422 fail-closed, nada gravado.
test("T-03 register-performed falha fechado em datas, t0 e prazo inválidos", async () => {
  const { tenantId } = await setup();
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const who = actor(tenantId);

  const p1 = await makeProcess(tenantId, t0, FEDERAL);
  await expectReason(() => svc.registerPerformed(who, p1, { channel: "POSTAL", issued_at: new Date(t0.getTime() - MS_PER_DAY).toISOString(), ar_number: "AR1" }), 422, "invalid_fact_date");
  assert.equal((await svc.list(who, p1)).length, 0, "nada gravado (fato anterior ao recolhimento)");

  const p2 = await makeProcess(tenantId, t0, FEDERAL);
  await expectReason(() => svc.registerPerformed(who, p2, { channel: "POSTAL", issued_at: new Date(Date.now() + MS_PER_DAY).toISOString(), ar_number: "AR1" }), 422, "invalid_fact_date");

  const p3 = await makeProcess(tenantId, t0, FEDERAL, false); // sem transição ⇒ sem entered_at
  await expectReason(() => svc.registerPerformed(who, p3, { channel: "POSTAL", issued_at: new Date(Date.now() - MS_PER_DAY).toISOString(), ar_number: "AR1" }), 422, "entered_at_required");

  const p4 = await makeProcess(tenantId, t0, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 0, noticeEdictDay: 0 });
  await expectReason(() => svc.registerPerformed(who, p4, { channel: "POSTAL", issued_at: new Date(Date.now() - MS_PER_DAY).toISOString(), ar_number: "AR1" }), 422, "missing_owner_deadline");
});

// T-04 — prova adequada ao canal: POSTAL/SNE aceitam AR/protocolo; IN_PERSON/EDICT exigem comprovante da categoria.
test("T-04 register-performed exige a prova correta em cada canal", async () => {
  const { tenantId } = await setup();
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const who = actor(tenantId);
  const fact = new Date(Date.now() - 5 * MS_PER_DAY).toISOString();
  const doc = (type: string) => ({ file_url: "https://provider.local/receipt.pdf", proof_type: type });

  // POSTAL: AR satisfaz; sem prova ⇒ 422.
  const pOk = await makeProcess(tenantId, t0, FEDERAL);
  assert.equal((await svc.registerPerformed(who, pOk, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" })).status, "ISSUED");
  const pNo = await makeProcess(tenantId, t0, FEDERAL);
  await expectReason(() => svc.registerPerformed(who, pNo, { channel: "POSTAL", issued_at: fact }), 422, "proof_required");

  // SNE: protocolo (ar_number) satisfaz.
  const pSne = await makeProcess(tenantId, t0, FEDERAL);
  assert.equal((await svc.registerPerformed(who, pSne, { channel: "SNE", issued_at: fact, ar_number: "PROTO1" })).status, "ISSUED");

  // IN_PERSON: termo (comprovante da categoria) satisfaz; só AR NÃO satisfaz; categoria errada NÃO satisfaz.
  const pPerson = await makeProcess(tenantId, t0, FEDERAL);
  assert.equal((await svc.registerPerformed(who, pPerson, { channel: "IN_PERSON", issued_at: fact, ...doc("IN_PERSON") })).status, "ISSUED");
  const pPersonAr = await makeProcess(tenantId, t0, FEDERAL);
  await expectReason(() => svc.registerPerformed(who, pPersonAr, { channel: "IN_PERSON", issued_at: fact, ar_number: "AR9" }), 422, "proof_required");
  const pPersonWrong = await makeProcess(tenantId, t0, FEDERAL);
  await expectReason(() => svc.registerPerformed(who, pPersonWrong, { channel: "IN_PERSON", issued_at: fact, ...doc("POSTAL") }), 422, "proof_required");

  // EDICT: publicação (comprovante) satisfaz.
  const pEdict = await makeProcess(tenantId, t0, FEDERAL);
  assert.equal((await svc.registerPerformed(who, pEdict, { channel: "EDICT", issued_at: fact, ...doc("EDICT") })).status, "ISSUED");
});

// T-12 — allowlist: a resposta (9 chaves) e o payload do evento não vazam recipient_ref/issue_note/AR/PII.
test("T-12 evento auditoria DTO e log obedecem allowlist sem PII ou segredo", async () => {
  const { tenantId } = await setup();
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const who = actor(tenantId);
  const result = await svc.registerPerformed(who, await makeProcess(tenantId, t0, FEDERAL), {
    channel: "POSTAL",
    issued_at: new Date(Date.now() - 5 * MS_PER_DAY).toISOString(),
    ar_number: "ARSENTINELA",
    recipient_ref: "SENTINELA-DESTINATARIO",
    note: "SENTINELA-NOTA",
  });
  const dto = toRegisterPerformedDto(result);
  assert.deepEqual(Object.keys(dto).sort(), ["channel", "createdAt", "createdBy", "dueAt", "id", "issuedAt", "kind", "processId", "status"]);
  const dtoJson = JSON.stringify(dto);
  for (const sentinel of ["SENTINELA-DESTINATARIO", "SENTINELA-NOTA", "ARSENTINELA"]) {
    assert.equal(dtoJson.includes(sentinel), false, `DTO não expõe ${sentinel}`);
  }
  // Payload do CustodyEvent issued: só event/kind/notificationId/dueAt/status/channel — nunca recipientRef.
  const payload = buildNotificationEventPayload({ ...result, recipientRef: "SENTINELA-DESTINATARIO", issueNote: "SENTINELA-NOTA" }, "issued") as Record<string, unknown>;
  assert.equal("recipientRef" in payload, false);
  assert.equal(JSON.stringify(payload).includes("SENTINELA"), false);
});

// T-13 — ISSUED sai da fila "a notificar" e aparece na trilha com ISSUED.
test("T-13 registro ISSUED sai da fila e aparece na trilha", async () => {
  const { tenantId } = await setup();
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const who = actor(tenantId);
  const processId = await makeProcess(tenantId, t0, FEDERAL);

  const before = await svc.listToNotify(who, {});
  assert.ok(before.items.some((item) => item.vehicle.processId === processId && item.kind === "OWNER_INITIAL"), "antes: OWNER_INITIAL pendente na fila");

  await svc.registerPerformed(who, processId, { channel: "POSTAL", issued_at: new Date(Date.now() - 5 * MS_PER_DAY).toISOString(), ar_number: "AR9" });

  const after = await svc.listToNotify(who, {});
  assert.equal(after.items.some((item) => item.vehicle.processId === processId && item.kind === "OWNER_INITIAL"), false, "depois: OWNER_INITIAL saiu da fila");
  const trail = await svc.list(who, processId);
  assert.equal(trail.filter((n: ProcessNotification) => n.kind === "OWNER_INITIAL" && n.status === "ISSUED").length, 1);
});

// T-15 — o ato NUNCA cria WAIVED; waive segue exigindo reason sobre DUE.
test("T-15 register-performed nunca cria WAIVED; registro repetido ⇒ 409", async () => {
  const { tenantId } = await setup();
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const who = actor(tenantId);
  const processId = await makeProcess(tenantId, t0, FEDERAL);
  const r1 = await svc.registerPerformed(who, processId, { channel: "POSTAL", issued_at: new Date(Date.now() - 5 * MS_PER_DAY).toISOString(), ar_number: "AR9" });
  assert.equal(r1.status, "ISSUED");
  assert.notEqual(r1.status as string, "WAIVED");
  // Segundo registro ⇒ 409 already_registered (o caminho DUE→ISSUED é o normal sobre o ID existente).
  await expectReason(() => svc.registerPerformed(who, processId, { channel: "POSTAL", issued_at: new Date(Date.now() - 4 * MS_PER_DAY).toISOString(), ar_number: "AR10" }), 409, "already_registered");
});

// 404 uniforme: sem leitor de escopo (default fail-closed) ⇒ 404; processo de outra tenant ⇒ 404; inexistente ⇒ 404.
test("A-09 404 uniforme: escopo fail-closed, outra organização e inexistente", async () => {
  const { tenantId } = await setup();
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const who = actor(tenantId);
  const fact = new Date(Date.now() - 5 * MS_PER_DAY).toISOString();
  const processId = await makeProcess(tenantId, t0, FEDERAL);

  // Leitor explícito SEM concessão ⇒ fail-closed ⇒ 404 (nunca escopo universal). Sem leitor é 503 (F07a).
  const svcClosed = createMemoryNotificationService({ listByUserForTenant: async () => [] });
  await expectReason(() => svcClosed.registerPerformed(who, processId, { channel: "POSTAL", issued_at: fact, ar_number: "AR1" }), 404, "process_not_found");

  // Inexistente ⇒ 404 idêntico.
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  await expectReason(() => svc.registerPerformed(who, randomUUID(), { channel: "POSTAL", issued_at: fact, ar_number: "AR1" }), 404, "process_not_found");

  // Outra organização ⇒ 404 idêntico.
  await expectReason(() => svc.registerPerformed(actor(randomUUID()), processId, { channel: "POSTAL", issued_at: fact, ar_number: "AR1" }), 404, "process_not_found");
});

// A-02/A-13 — corpo com kind é recusado (allowlist); o servidor fixa OWNER_INITIAL.
test("A-02 corpo com kind é recusado pela allowlist", async () => {
  const { tenantId } = await setup();
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
  const who = actor(tenantId);
  const processId = await makeProcess(tenantId, t0, FEDERAL);
  await expectReason(() => svc.registerPerformed(who, processId, { channel: "POSTAL", issued_at: new Date(Date.now() - 5 * MS_PER_DAY).toISOString(), ar_number: "AR9", kind: "COMPLEMENTARY_EDICT" }), 400, "kind_not_allowed");
  await expectReason(() => svc.registerPerformed(who, processId, { channel: "POSTAL", issued_at: new Date(Date.now() - 5 * MS_PER_DAY).toISOString(), ar_number: "AR9", tenant_id: randomUUID() }), 400, "tenant_not_allowed");
});

// R2-1882 — guarda de existência no GET: processo de outra organização / inexistente ⇒ 404 (não 200 vazio).
test("R2-1882 GET da trilha: processo inexistente/outra organização ⇒ 404", async () => {
  const { tenantId } = await setup();
  const svc = createMemoryNotificationService(ORG_WIDE_READER);
  const who = actor(tenantId);
  await expectReason(() => svc.list(who, randomUUID()), 404, "process_not_found");
});

// ── T-10 — o gate de permissão da ROTA nova: register-performed exige impound:notify (M-04). ────────────────────
// Monta o router real e chama pela HTTP (contrato local de auth por cabeçalho), provando a fiação controller→serviço.
const routeApp = express();
routeApp.use(express.json());
routeApp.use("/api/v1", createImpoundRouter());
const routeServer = routeApp.listen(0, "127.0.0.1");
const routeListening = new Promise<void>((resolve) => routeServer.once("listening", () => resolve()));
after(async () => {
  await new Promise<void>((resolve, reject) => routeServer.close((e) => (e ? reject(e) : resolve())));
});
async function routeCall(headers: Record<string, string>, body: unknown): Promise<{ status: number; reason: string }> {
  await routeListening;
  const { port } = routeServer.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${randomUUID()}/notifications/register-performed`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: { error?: { reason?: string }; reason?: string } | undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, reason: json?.error?.reason ?? json?.reason ?? "" };
}
function routeHeaders(tenantId: string, userId: string, permissions: string[]): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": permissions.join(",") };
}

test("T-10 register-performed exige impound:notify na rota; sem notify 403; com notify passa o gate", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const body = { channel: "POSTAL", issued_at: new Date(Date.now() - 5 * MS_PER_DAY).toISOString(), ar_number: "AR1" };
  // Sem impound:notify (só leitura) ⇒ 403 permission_required. M-04 (gate vira impound:read) faz isto virar 404 ⇒ vermelho.
  const noNotify = await routeCall(routeHeaders(tenantId, userId, ["impound:read"]), body);
  assert.equal(noNotify.status, 403, "sem impound:notify ⇒ 403");
  assert.equal(noNotify.reason, "permission_required");
  // Sem tenant ⇒ 403 tenant_required (o contexto do ator é obrigatório; corpo/origem não têm poder).
  const noTenant = await routeCall({ "x-user-id": userId, "x-role": "manager", "x-permissions": "impound:notify" }, body);
  assert.equal(noTenant.status, 403, "sem tenant ⇒ 403");
  // Com impound:notify o gate PASSA e a rota alcança o serviço; processo inexistente ⇒ 404 process_not_found (fiação provada).
  const withNotify = await routeCall(routeHeaders(tenantId, userId, ["impound:read", "impound:notify"]), body);
  assert.equal(withNotify.status, 404, "com impound:notify o gate passa; processo inexistente ⇒ 404");
  assert.equal(withNotify.reason, "process_not_found");
});
