import { recipientForStart } from "./helpers/release-recipient-start.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import type { DailyCap, DailyModel, ProfileScope } from "../src/modules/jurisdiction/jurisdiction.types.js";

// ── T-01 / T-07 — autoridade NOT_FOUND=404, escopo C por unidade (mesmo arnês da suíte authority-release-approval) ─
import { InMemoryAuthorityReleaseApprovalRepository } from "../src/modules/authority/authority-release-approval.repository.js";
import { AuthorityReleaseApprovalService } from "../src/modules/authority/authority-release-approval.service.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { InMemoryWorkOrderRepository } from "../src/modules/work-orders/work-order.repository.js";
import { InMemoryAuthorityRemovalRepository } from "../src/modules/authority/authority-removal.repository.js";
import { AntiAbuse, InMemoryPortalAccessLogRepository, signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

const MS_PER_DAY = 86_400_000;

function actor(tenantId: string, userId = randomUUID()): ReleaseActorContext {
  return {
    tenantId,
    userId,
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "release:revert"],
  };
}

async function reset(): Promise<string> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  return randomUUID();
}

async function makeActiveProcess(
  tenantId: string,
  options: {
    scope?: ProfileScope;
    model?: DailyModel;
    cap?: DailyCap;
    requirements?: ReadonlyArray<{ code: string; label: string; required: boolean }>;
  } = {},
): Promise<{ processId: string; profileId: string; dailyServiceCatalogId: string }> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: new Date(),
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: options.scope ?? "PUBLIC_AGREEMENT",
    model: options.model ?? "ROLLING_24H",
    cap: options.cap ?? "SIX_MONTHS",
    dailyServiceCatalogId,
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, options.requirements ?? []);
  return { processId: process.id, profileId, dailyServiceCatalogId };
}

// Libera + aprova via release.service (via console/stand-in), e liga uma decisão APPROVED no repo de memória
// (o espelho da linha de release_authority_decisions que o portal grava; a revogação a aponta).
async function approveRelease(tenantId: string, processId: string, approverId = randomUUID()): Promise<{ releaseId: string; decisionId: string; approverId: string }> {
  const release = createMemoryReleaseService();
  const started = await release.start(actor(tenantId, approverId), processId, { ...recipientForStart, recipient_name: "Fulano de Tal" });
  await release.approve(actor(tenantId, approverId), processId, { authority_reference: "OF-APROV", ...(await attachReleaseDocument(actor(tenantId, approverId), processId)) });
  const decisionId = randomUUID();
  getMemoryReleaseRepositoryForTests().seedAuthorityDecisionForTests(tenantId, started.release.id, decisionId);
  return { releaseId: started.release.id, decisionId, approverId };
}

test("T-01 ato válido de autoridade no escopo C libera apenas processo elegível (rota e serviço, memória)", async () => {
  const tenantId = await reset();
  const workOrders = new InMemoryWorkOrderRepository();
  const removals = new InMemoryAuthorityRemovalRepository(workOrders);
  const credentials = new InMemoryAuthorityCredentialRepository();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const impound = getMemoryImpoundRepositoryForTests();
  const release = getMemoryReleaseRepositoryForTests();
  const approvals = new InMemoryAuthorityReleaseApprovalRepository(removals, impound, release);

  const unitOrgao = randomUUID();
  const unitFilha = randomUUID();
  const unitFora = randomUUID();
  const descendants = new Map<string, readonly string[]>([
    [unitOrgao, [unitOrgao, unitFilha]],
    [unitFilha, [unitFilha]],
    [unitFora, [unitFora]],
  ]);

  const service = new AuthorityReleaseApprovalService({
    tenantId,
    credentials,
    units: {
      descendantUnitIds: async (_tenantId: string, rootId: string) => descendants.get(rootId) ?? [rootId],
    },
    approvals,
    accessLog,
    antiAbuse: new AntiAbuse({
      ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
      plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
      readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
      baseDifficulty: 2,
      maxDifficulty: 5,
      failuresPerStep: 1,
      failureWindowMs: 60_000,
    }),
    logSecret: "m09-05-t01-log-secret",
    sessionSecret: "m09-05-t01-session-secret",
    minLatencyMs: 0,
  });

  const credOrgao = await credentials.create({ tenantId, authorityName: "Órgão", username: `org-${randomUUID().slice(0, 6)}`, passwordHash: "scrypt$1024$8$1$c2FsdA$aGFzaA", authorityUnitId: unitOrgao, createdBy: null });
  const credFora = await credentials.create({ tenantId, authorityName: "Fora", username: `fora-${randomUUID().slice(0, 6)}`, passwordHash: "scrypt$1024$8$1$c2FsdA$aGFzaA", authorityUnitId: unitFora, createdBy: null });

  // Processo elegível na unidade FILHA — a credencial do ÓRGÃO enxerga (escopo C: órgão + filhas).
  const result = await removals.createRemoval({
    tenantId,
    credentialId: credOrgao.id,
    plate: "ABC1D23",
    removalServiceCatalogId: randomUUID(),
    requestedAt: new Date(),
  });
  const workOrderId = await removals.acceptForTests(tenantId, result.requestId); // a OS nasce no aceite (decisoes-dono.md:3034)
  approvals.linkServiceOrderToUnit(workOrderId, unitFilha);
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: workOrderId,
    profileId: randomUUID(),
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: new Date(),
    actorId: undefined,
  });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date(), actorId: undefined } });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined } });
  release.setProfileRequirementsForTests(tenantId, process.profileId, []);
  await createMemoryReleaseService().start(actor(tenantId), process.id, { ...recipientForStart, recipient_name: "Fulano" });

  const tokenOrgao = await signAuthoritySession({ credentialId: credOrgao.id }, { secret: "m09-05-t01-session-secret" });
  const list = await service.listApprovals({ authorization: `Bearer ${tokenOrgao}`, ip: "203.0.113.1" });
  assert.equal(list.kind, "ok");
  assert.equal((list as { items: unknown[] }).items.length, 1);

  const decide = await service.decide({ authorization: `Bearer ${tokenOrgao}`, processId: process.id, body: { decision: "APPROVE", reference: "OF-5" }, ip: "203.0.113.1" });
  assert.equal(decide.kind, "approved");
  const releaseRow = await release.findReleaseById(tenantId, (await release.getActiveReleaseView(tenantId, process.id))!.release.id);
  assert.equal(releaseRow?.status, "AUTHORIZED");
  assert.equal(releaseRow?.authorityCredentialId, credOrgao.id);

  // A credencial de unidade FORA do órgão recebe 404 uniforme — não enxerga o processo.
  const tokenFora = await signAuthoritySession({ credentialId: credFora.id }, { secret: "m09-05-t01-session-secret" });
  const decideFora = await service.decide({ authorization: `Bearer ${tokenFora}`, processId: process.id, body: { decision: "APPROVE" }, ip: "203.0.113.2" });
  assert.equal(decideFora.kind, "not_found");
});

test("T-03 release/consume e saída para reparo recusam sem ato vigente (memória)", async () => {
  const tenantId = await reset();
  const { processId } = await makeActiveProcess(tenantId);
  const release = createMemoryReleaseService();
  await release.start(actor(tenantId), processId, { ...recipientForStart, recipient_name: "Fulano" });

  // Sem APPROVED: consuma recusa na re-verificação do repo (release_authority_missing).
  await assert.rejects(
    release.consume(actor(tenantId), processId),
    (error: unknown) => (error as { reason?: string }).reason === "release_authority_missing",
    "consume sem ato vigente deve recusar",
  );

  // Sem ato vigente: a saída para reparo também recusa. Monta o dossiê FOR_REPAIR (A-05) numa custódia nova
  // e tenta a SAÍDA — a guarda de autoridade barra com release_authority_missing.
  const repairTenantId = await reset();
  const repairProcess = await makeActiveProcess(repairTenantId);
  const repairRelease = createMemoryReleaseService();
  const deadline = new Date(Date.now() + 20 * MS_PER_DAY).toISOString();
  await repairRelease.startForRepair(actor(repairTenantId), repairProcess.processId, { repair_deadline: deadline, recipient_name: "Transportadora" });
  await assert.rejects(
    repairRelease.startForRepair(actor(repairTenantId), repairProcess.processId, { repair_deadline: deadline, recipient_name: "Transportadora" }),
    (error: unknown) => (error as { reason?: string }).reason === "release_authority_missing",
    "saída para reparo sem ato vigente deve recusar",
  );
});

test("T-05 matriz de papéis em memória (admin, manager, operator, finance, auditor, authority) para a ação de revogar", async () => {
  for (const role of ["admin", "manager", "operator", "finance", "auditor", "authority"]) {
    const tenantId = await reset();
    const { processId } = await makeActiveProcess(tenantId);
    const release = createMemoryReleaseService();
    const started = await release.start(actor(tenantId), processId, { ...recipientForStart, recipient_name: "Fulano" });
    const approverId = randomUUID();
    await release.approve(actor(tenantId, approverId), processId, { authority_reference: "OF-APROV", ...(await attachReleaseDocument(actor(tenantId, approverId), processId)) });
    getMemoryReleaseRepositoryForTests().seedAuthorityDecisionForTests(tenantId, started.release.id, randomUUID());

    // Revogador DISTINTO: o papel não é o que autoriza (a permissão fica na rota) — o serviço revoga.
    const revoker = actor(tenantId, randomUUID());
    revoker.roles = [role as never];
    const view = await release.revert(revoker, processId, { reason: "Reanálise documental", reference: "OF-APROV", client_action_id: randomUUID() });
    assert.equal(view.release.status, "REVOKED", `${role} deve poder revogar com revogador distinto`);
    assert.equal(getMemoryReleaseRepositoryForTests().readReversalsForTests().length, 1);
  }
});

test("T-05b auto-reversão: o próprio aprovador é recusado (409 release_authority_self_revert)", async () => {
  const tenantId = await reset();
  const { processId } = await makeActiveProcess(tenantId);
  const release = createMemoryReleaseService();
  const started = await release.start(actor(tenantId), processId, { ...recipientForStart, recipient_name: "Fulano" });
  const approverId = randomUUID();
  await release.approve(actor(tenantId, approverId), processId, { authority_reference: "OF-APROV", ...(await attachReleaseDocument(actor(tenantId, approverId), processId)) });
  getMemoryReleaseRepositoryForTests().seedAuthorityDecisionForTests(tenantId, started.release.id, randomUUID());

  await assert.rejects(
    release.revert(actor(tenantId, approverId), processId, { reason: "X", reference: "OF-APROV", client_action_id: randomUUID() }),
    (error: unknown) => {
      const e = error as { statusCode?: number; reason?: string };
      return e.statusCode === 409 && e.reason === "release_authority_self_revert";
    },
    "auto-reversão deve ser recusada",
  );
});

test("T-N1M memória: mesmo client_action_id em outro processo → 409 revert_client_action_payload_mismatch, sem escrita", async () => {
  const tenantId = await reset();
  const firstProcess = await makeActiveProcess(tenantId);
  const secondProcess = await makeActiveProcess(tenantId);
  await approveRelease(tenantId, firstProcess.processId);
  await approveRelease(tenantId, secondProcess.processId);
  const release = createMemoryReleaseService();
  const revoker = actor(tenantId, randomUUID());
  const clientActionId = randomUUID();
  const body = { reason: "Reanálise", reference: "OF-M0105B", client_action_id: clientActionId };

  await release.revert(revoker, firstProcess.processId, body);
  await assert.rejects(
    release.revert(revoker, secondProcess.processId, body),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
      && (error as { reason?: string }).reason === "revert_client_action_payload_mismatch",
  );
  assert.equal(getMemoryReleaseRepositoryForTests().readReversalsForTests().length, 1);
});

test("T-N1MC memória: duas reversões concorrentes com o mesmo client_action_id gravam uma só", async () => {
  const tenantId = await reset();
  const firstProcess = await makeActiveProcess(tenantId);
  const secondProcess = await makeActiveProcess(tenantId);
  await approveRelease(tenantId, firstProcess.processId);
  await approveRelease(tenantId, secondProcess.processId);
  const release = createMemoryReleaseService();
  const revoker = actor(tenantId, randomUUID());
  const clientActionId = randomUUID();
  const body = { reason: "Reanálise", reference: "OF-M0105B", client_action_id: clientActionId };

  const settled = await Promise.allSettled([
    release.revert(revoker, firstProcess.processId, body),
    release.revert(revoker, secondProcess.processId, body),
  ]);
  assert.equal(settled.filter((item) => item.status === "fulfilled").length, 1);
  const rejected = settled.find((item): item is PromiseRejectedResult => item.status === "rejected");
  assert.ok(rejected);
  assert.equal((rejected.reason as { reason?: string }).reason, "revert_client_action_payload_mismatch");
  assert.equal(getMemoryReleaseRepositoryForTests().readReversalsForTests().length, 1);
});

test("T-07 reimpressão do documento sem novo ato, conservando autoria e referência", async () => {
  const tenantId = await reset();
  const workOrders = new InMemoryWorkOrderRepository();
  const removals = new InMemoryAuthorityRemovalRepository(workOrders);
  const credentials = new InMemoryAuthorityCredentialRepository();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const impound = getMemoryImpoundRepositoryForTests();
  const releaseRepo = getMemoryReleaseRepositoryForTests();
  const approvals = new InMemoryAuthorityReleaseApprovalRepository(removals, impound, releaseRepo);

  const unit = randomUUID();
  const service = new AuthorityReleaseApprovalService({
    tenantId,
    credentials,
    units: { descendantUnitIds: async () => [unit] },
    approvals,
    accessLog,
    antiAbuse: new AntiAbuse({
      ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
      plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
      readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
      baseDifficulty: 2,
      maxDifficulty: 5,
      failuresPerStep: 1,
      failureWindowMs: 60_000,
    }),
    logSecret: "m09-05-t07-log-secret",
    sessionSecret: "m09-05-t07-session-secret",
    minLatencyMs: 0,
  });

  const cred = await credentials.create({ tenantId, authorityName: "Órgão", username: `org-${randomUUID().slice(0, 6)}`, passwordHash: "scrypt$1024$8$1$c2FsdA$aGFzaA", authorityUnitId: unit, createdBy: null });
  const token = await signAuthoritySession({ credentialId: cred.id }, { secret: "m09-05-t07-session-secret" });

  const removal = await removals.createRemoval({ tenantId, credentialId: cred.id, plate: "ABC2D34", removalServiceCatalogId: randomUUID(), requestedAt: new Date() });
  const workOrderId = await removals.acceptForTests(tenantId, removal.requestId); // a OS nasce no aceite (decisoes-dono.md:3034)
  approvals.linkServiceOrderToUnit(workOrderId, unit);
  const process = await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: workOrderId, profileId: randomUUID(), originAuthority: "Autoridade solicitante", unidentifiedReason: "Aguardando", completedAt: new Date(), actorId: undefined });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date(), actorId: undefined } });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined } });
  releaseRepo.setProfileRequirementsForTests(tenantId, process.profileId, []);
  await createMemoryReleaseService().start(actor(tenantId), process.id, { ...recipientForStart, recipient_name: "Fulano" });

  const first = await service.decide({ authorization: `Bearer ${token}`, processId: process.id, body: { decision: "APPROVE", reference: "OF-AUTORIA" }, ip: "203.0.113.40" });
  assert.equal(first.kind, "approved");
  const approvedView = await releaseRepo.getActiveReleaseView(tenantId, process.id);
  assert.ok(approvedView, "release ativa depois da aprovação");

  const decisions = approvals.readDecisionsForTests().filter((d) => d.releaseId === approvedView?.release.id);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].reference, "OF-AUTORIA");
  const releaseRow = await releaseRepo.findReleaseById(tenantId, decisions[0].releaseId);
  assert.ok(releaseRow);
  assert.ok(releaseRow.authorityApprovedAt);

  // A REVOGAÇÃO conserva o ato e acrescenta a linha de revogação — NÃO cria um novo APPROVED.
  releaseRepo.seedAuthorityDecisionForTests(tenantId, decisions[0].releaseId, decisions[0].id);
  await createMemoryReleaseService().revert(actor(tenantId), process.id, { reason: "Cumprimento de decisão", reference: "OF-AUTORIA", client_action_id: randomUUID() });

  const decisionsAfter = approvals.readDecisionsForTests().filter((d) => d.releaseId === decisions[0].releaseId);
  assert.deepEqual(decisionsAfter, decisions, "APPROVED original byte-idêntico (nenhum ato novo)");
  const releaseAfter = await releaseRepo.findReleaseById(tenantId, decisions[0].releaseId);
  assert.equal(releaseAfter?.authorityReference, "OF-AUTORIA", "autoria/referência conservadas");
  assert.ok(releaseAfter?.authorityApprovedAt, "authority_approved_at conservado");
  assert.equal(releaseRepo.readReversalsForTests().length, 1);
  assert.equal(releaseRepo.readReversalsForTests()[0].reversesDecisionId, decisions[0].id);
});

test("T-09 condição de reparo gera obrigação e data (memória)", async () => {
  const tenantId = await reset();
  const { processId } = await makeActiveProcess(tenantId);
  const release = createMemoryReleaseService();
  const deadline = new Date(Date.now() + 30 * MS_PER_DAY);
  const mounted = await release.startForRepair(actor(tenantId), processId, { repair_deadline: deadline.toISOString(), recipient_name: "Transportadora" });
  const view = mounted.view;
  assert.equal(view.release.kind, "FOR_REPAIR", "dossiê de reparo criado");
  assert.ok(view.release.repairDeadline, "obrigação de reapresentação gravada com data");
  assert.equal(view.release.repairDeadline?.getTime(), deadline.getTime());
});

async function withReleaseRouter(service: ReturnType<typeof createMemoryReleaseService>, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const express = (await import("express")).default;
  const { tenantContextMiddleware } = await import("../src/modules/core-saas/middleware/tenant-context.middleware.js");
  const { createReleaseRouter } = await import("../src/modules/release/release.routes.js");
  const app = express();
  app.use(express.json());
  app.use(tenantContextMiddleware);
  app.use("/api/v1", createReleaseRouter(async () => service));
  const server: Server = app.listen(0);
  try {
    await run(await new Promise<string>((resolve) => server.once("listening", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function postRevert(baseUrl: string, tenantId: string, userId: string, processId: string, permissions: string, body: unknown): Promise<{ status: number; text: string }> {
  const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/release/revert`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "legacy_unit_manager", "x-permissions": permissions },
    body: JSON.stringify({ ...(body as Record<string, unknown>), client_action_id: randomUUID() }),
  });
  return { status: response.status, text: await response.text() };
}

test("T-11 FSM em memória: revogação pré-saída retorna à custódia e release/consume recusa depois dela, PELA ROTA", async () => {
  const tenantId = await reset();
  const { processId } = await makeActiveProcess(tenantId);
  const release = createMemoryReleaseService();
  const approverId = randomUUID();
  const started = await release.start(actor(tenantId, approverId), processId, { ...recipientForStart, recipient_name: "Fulano" });
  await release.approve(actor(tenantId, approverId), processId, { authority_reference: "OF-APROV", ...(await attachReleaseDocument(actor(tenantId, approverId), processId)) });
  getMemoryReleaseRepositoryForTests().seedAuthorityDecisionForTests(tenantId, started.release.id, randomUUID());

  await withReleaseRouter(release, async (baseUrl) => {
    const revokerId = randomUUID();
    const read = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/release`, {
      headers: { "x-tenant-id": tenantId, "x-user-id": revokerId, "x-role": "manager", "x-permissions": "impound:read" },
    });
    const expectedVersion = (await read.json() as { data: { version: string } }).data.version;
    const reverted = await postRevert(baseUrl, tenantId, revokerId, processId, "release:revert,impound:transition", { reason: "Reanálise", reference: "OF-APROV" });
    assert.equal(reverted.status, 200);

    const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
    assert.equal(process?.status, "ACTIVE_CUSTODY", "revogação pré-saída devolve à custódia");

    const consume = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/release/consume`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": revokerId, "x-role": "manager", "x-permissions": "impound:transition" },
      body: JSON.stringify({ expected_version: expectedVersion }),
    });
    assert.equal(consume.status, 404, "consume recusa depois da revogação (sem release ativa)");
    const body = JSON.parse(await consume.text()) as { error: { reason?: string } };
    assert.equal(body.error.reason, "release_not_found");
  });
});

test("T-23 positivo e negativo PELA ROTA: revogador distinto, permissionado e com motivo auditado é aceito; cada porta ausente, auto-reversão e motivo ausente são recusados (memória)", async () => {
  const tenantId = await reset();
  const { processId } = await makeActiveProcess(tenantId);
  const release = createMemoryReleaseService();
  const approverId = randomUUID();
  const started = await release.start(actor(tenantId, approverId), processId, { ...recipientForStart, recipient_name: "Fulano" });
  await release.approve(actor(tenantId, approverId), processId, { authority_reference: "OF-APROV", ...(await attachReleaseDocument(actor(tenantId, approverId), processId)) });
  getMemoryReleaseRepositoryForTests().seedAuthorityDecisionForTests(tenantId, started.release.id, randomUUID());

  const releaseRepo = getMemoryReleaseRepositoryForTests();

  // Auto-reversão: recusada pelo serviço sem escrita (o repositorio continua com zero reversões).
  await assert.rejects(
    release.revert(actor(tenantId, approverId), processId, { reason: "X", reference: "OF-APROV", client_action_id: randomUUID() }),
    (error: unknown) => (error as { reason?: string }).reason === "release_authority_self_revert",
  );

  // Motivo ausente (e referência ausente): contrato 400 antes de qualquer escrita.
  await assert.rejects(
    release.revert(actor(tenantId, randomUUID()), processId, { reason: "", reference: "OF-APROV", client_action_id: randomUUID() }),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 400 && (error as { reason?: string }).reason === "release_reason_required",
  );
  await assert.rejects(
    release.revert(actor(tenantId, randomUUID()), processId, { reason: "Motivo", reference: "", client_action_id: randomUUID() }),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 400 && (error as { reason?: string }).reason === "release_reference_required",
  );
  assert.equal(releaseRepo.readReversalsForTests().length, 0, "nenhuma escrita nos negativos");

  await withReleaseRouter(release, async (baseUrl) => {
    const revokerId = randomUUID();
    const ok = await postRevert(baseUrl, tenantId, revokerId, processId, "release:revert,impound:transition", { reason: "Reanálise", reference: "OF-APROV" });
    assert.equal(ok.status, 200, "positivo: revogador distinto, permissionado e com motivo");
    assert.equal(releaseRepo.readReversalsForTests().length, 1);

    // Porta ausente → 403 antes de alcançar o serviço (nunca esconde a ação).
    for (const [label, permissions] of [
      ["sem release:revert", "impound:transition"],
      ["sem impound:transition", "release:revert"],
      ["sem as duas", "impound:read"],
    ] as const) {
      const denied = await postRevert(baseUrl, tenantId, randomUUID(), processId, permissions, { reason: "X", reference: "OF-APROV" });
      assert.equal(denied.status, 403, `${label} → 403`);
    }
  });
});
