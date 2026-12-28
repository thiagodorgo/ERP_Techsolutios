// B-LEG-M14-03P — regras da promoção auditada de registro histórico encerrado a trabalho vivo.
// Fonte da regra: pergunta 12 do M14 (decidida na RECOMENDAÇÃO — D-MIG-LOTE-DECISOES-NA-RECOMENDACAO)
// e o contrato da ação em EXEC/decisoes-propostas/B-LEG-M14-03.md §5:
//   outro administrador aprova · nasce processo NOVO ligado ao histórico · efeitos começam na data
//   aprovada · sem recálculo retroativo automático · aprovação vinculada a origem+destino+motivo,
//   uso único e 24 h · repetição do mesmo pedido devolve o mesmo processo · segundo destino = conflito
//   · criação+vínculo indivisíveis · o evento é de hoje.
// Cada teste abaixo tem a mutação nomeada no diário do bloco.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { HistoricalRecord } from "@prisma/client";

import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { legacyArchivePromotionHash, legacyArchivePromotionMetadata } from "../src/modules/legacy-archive/legacy-archive.audit.js";
import { LegacyArchivePromotionService } from "../src/modules/legacy-archive/legacy-archive-promotion.service.js";
import { PROMOTABLE_LEGACY_SOURCES, PROMOTION_APPROVAL_HOURS, type LegacyPromotionRequest } from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";
import { LegacyArchivePromotionValidationError, parseLegacyPromotionApprovalId, parseLegacyPromotionRecordId, parseLegacyPromotionRequest } from "../src/modules/legacy-archive/legacy-archive-promotion.validators.js";
import { LegacyArchiveError } from "../src/modules/legacy-archive/legacy-archive.service.js";
import type { ApprovalActorContext, OperationalApproval } from "../src/modules/work-orders/approval.types.js";
import { ApprovalError } from "../src/modules/work-orders/approval.types.js";
import { FakeLegacyArchivePromotionRepository, PROMOTION_BATCH_ID, PROMOTION_MOTIVO, PROMOTION_OTHER_YARD_ID, PROMOTION_PLATE, PROMOTION_PROFILE_ID, PROMOTION_RECORD_ID, PROMOTION_YARD_ID, USER_ADMIN_APPROVER, promotableRecord, promotionRequest } from "./legacy-archive-promotion-test-support.js";
import { FakeLegacyArchiveRepository, TENANT_A, TENANT_B, USER_ADMIN, memoryApprovalService } from "./legacy-archive-test-support.js";

const OTHER_PROFILE_ID = "50000000-0000-4000-8000-000000000002";
const HISTORICAL_BUSINESS_DATE = "2024-03-01T12:00:00.000Z";
// Terceiro administrador: não pediu e não decidiu. Precisa ser DISTINTO dos dois para que a prova de
// "só o solicitante executa" não seja mascarada pela regra de segregação de função.
const USER_ADMIN_THIRD = "20000000-0000-4000-8000-000000000004";

type Harness = {
  readonly read: FakeLegacyArchiveRepository;
  readonly promotion: FakeLegacyArchivePromotionRepository;
  readonly service: LegacyArchivePromotionService;
};

function adminActor(overrides: Partial<AuthenticatedActor> = {}): AuthenticatedActor {
  return {
    tenantId: TENANT_A,
    userId: USER_ADMIN,
    roles: ["tenant_admin"],
    permissions: ROLE_PERMISSIONS.tenant_admin,
    explicitPermissions: false,
    ...overrides,
  };
}

function approverContext(userId: string = USER_ADMIN_APPROVER, roles: AuthenticatedActor["roles"] = ["tenant_admin"]): ApprovalActorContext {
  return { tenantId: TENANT_A, userId, roles, permissions: ROLE_PERMISSIONS.tenant_admin };
}

const organizationScopeReader: UserAccessScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
};

function harness(options: { readonly record?: HistoricalRecord | null; readonly accessScopes?: UserAccessScopeReader } = {}): Harness {
  const read = new FakeLegacyArchiveRepository();
  read.records = options.record === null ? [] : [options.record ?? promotableRecord()];
  const promotion = new FakeLegacyArchivePromotionRepository();
  const service = new LegacyArchivePromotionService(read, promotion, async () => memoryApprovalService(), options.accessScopes ?? organizationScopeReader);
  return { read, promotion, service };
}

// A decisão mora na fila durável (ApprovalService real, em memória); a execução relê a fila pelo porto
// de leitura do arquivo. `approvalRecordFrom` publica a linha decidida nesse porto, e `decidedAt`
// permite simular aprovação antiga (expiração) sem esperar.
function approvalRecordFrom(approval: OperationalApproval, decidedAt?: Date) {
  return {
    id: approval.id,
    entity_type: approval.entityType,
    entity_id: approval.entityId,
    status: approval.status,
    requested_by_user_id: approval.requestedByUserId,
    decided_by_user_id: approval.decidedByUserId ?? null,
    decided_at: decidedAt ?? approval.decidedAt ?? null,
  };
}

function archiveError(statusCode: number, reason: string) {
  return (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === statusCode && error.reason === reason;
}

test("B-LEG-M14-03P P1: a promoção é do administrador da organização e de mais ninguém", () => {
  assert.ok(ROLE_PERMISSIONS.tenant_admin.includes("legacy_archive:promote"), "tenant_admin recebe a chave");
  assert.ok(ROLE_PERMISSIONS.platform_admin.includes("legacy_archive:promote"), "papéis de plataforma herdam o catálogo, mas o serviço os recusa");
  for (const role of ["manager", "operator", "finance", "inventory", "field_technician", "auditor", "support"] as const) {
    assert.equal((ROLE_PERMISSIONS[role] as readonly string[]).includes("legacy_archive:promote"), false, `${role} NÃO recebe a chave da promoção`);
  }
});

test("B-LEG-M14-03P P2: identidade de plataforma é recusada antes de qualquer repositório", async () => {
  const h = harness();
  const actor = adminActor({ roles: ["platform_admin"], permissions: ROLE_PERMISSIONS.platform_admin });
  const request = promotionRequest();
  await assert.rejects(
    h.service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request),
    archiveError(403, "platform_identity_forbidden"),
  );
  await assert.rejects(
    h.service.executePromotion(actor, PROMOTION_RECORD_ID, randomUUID(), request),
    archiveError(403, "platform_identity_forbidden"),
  );
  assert.deepEqual(h.read.calls, [], "nenhuma leitura aconteceu");
  assert.deepEqual(h.promotion.executions, [], "nenhuma execução aconteceu");
});

test("B-LEG-M14-03P P3: sem a chave de promoção o backend recusa, ainda que a tela esteja aberta", async () => {
  const h = harness();
  const actor = adminActor({ permissions: ROLE_PERMISSIONS.tenant_admin.filter((key) => key !== "legacy_archive:promote") });
  const request = promotionRequest();
  await assert.rejects(h.service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request), archiveError(403, "promote_permission_required"));
  await assert.rejects(h.service.executePromotion(actor, PROMOTION_RECORD_ID, randomUUID(), request), archiveError(403, "promote_permission_required"));
  assert.deepEqual(h.read.calls, []);
  assert.deepEqual(h.promotion.executions, []);
});

test("B-LEG-M14-03P A01-serviço: permissão do destino é exigida no pedido e revalidada na execução", async () => {
  const h = harness();
  const approvals = memoryApprovalService();
  const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => approvals, organizationScopeReader);
  const request = promotionRequest();
  const authorized = adminActor();
  const withoutDestination = adminActor({
    permissions: ROLE_PERMISSIONS.tenant_admin.filter((key) => key !== "impound:create"),
  });

  await assert.rejects(
    service.requestPromotionApproval(withoutDestination, PROMOTION_RECORD_ID, request),
    archiveError(403, "destination_permission_required"),
  );
  assert.deepEqual(h.read.calls, [], "o pedido sem permissão do destino para antes de ler o arquivo");

  const { approval } = await service.requestPromotionApproval(authorized, PROMOTION_RECORD_ID, request);
  h.read.approval = approvalRecordFrom(await approvals.approve(approverContext(), approval.id, {}));
  await assert.rejects(
    service.executePromotion(withoutDestination, PROMOTION_RECORD_ID, approval.id, request),
    archiveError(403, "destination_permission_required"),
  );
  assert.deepEqual(h.promotion.executions, [], "revogar a permissão entre pedido e execução impede criar o processo");
});

test("B-LEG-M14-03P P4: só a tabela reconhecida, encerrada e histórica pode virar trabalho", async () => {
  assert.deepEqual([...PROMOTABLE_LEGACY_SOURCES], ["veiculos"], "allowlist fail-closed e curta");
  const refusals: ReadonlyArray<{ readonly overrides: Partial<HistoricalRecord>; readonly reason: string }> = [
    { overrides: { source_table: "status_veiculos" }, reason: "source_not_promotable" },
    { overrides: { source_table: "conta_corrente" }, reason: "source_not_promotable" },
    { overrides: { period_state: "open" }, reason: "record_not_closed" },
    { overrides: { record_class: "test" }, reason: "record_class_not_promotable" },
  ];
  for (const refusal of refusals) {
    const h = harness({ record: promotableRecord(refusal.overrides) });
    await assert.rejects(
      h.service.requestPromotionApproval(adminActor(), PROMOTION_RECORD_ID, promotionRequest()),
      archiveError(422, refusal.reason),
      `esperava 422 ${refusal.reason} para ${JSON.stringify(refusal.overrides)}`,
    );
    assert.deepEqual(h.promotion.executions, []);
  }
  // Inexistente e registro de OUTRA organização recebem o MESMO 404 (não vira oráculo de existência).
  for (const record of [null, promotableRecord({ tenant_id: TENANT_B })]) {
    const h = harness({ record });
    await assert.rejects(
      h.service.requestPromotionApproval(adminActor(), PROMOTION_RECORD_ID, promotionRequest()),
      archiveError(404, "not_found"),
    );
  }
  // `record_class: "both"` também é promovível (o registro é histórico e corrente ao mesmo tempo).
  const both = harness({ record: promotableRecord({ record_class: "both" }) });
  const requested = await both.service.requestPromotionApproval(adminActor(), PROMOTION_RECORD_ID, promotionRequest());
  assert.equal(requested.recordId, PROMOTION_RECORD_ID);
});

test("T-F6-EXCLUIDO-PROMOCAO: excluído fechado não gera aprovação nem promove aprovação anterior", async () => {
  const h = harness({ record: promotableRecord({ payload: { ve_apagado: "N", ve_data_saida: "2024-03-01" } }) });
  const approvals = memoryApprovalService();
  let approvalRequests = 0;
  const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => {
    approvalRequests += 1;
    return approvals;
  }, organizationScopeReader);
  const actor = adminActor();
  const request = promotionRequest();
  const { approval } = await service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request);
  h.read.approval = approvalRecordFrom(await approvals.approve(approverContext(), approval.id, {}));
  assert.equal(approvalRequests, 1, "controle: encerrado comum aceita pedido");

  h.read.records = [promotableRecord({ payload: { ve_apagado: "S", ve_data_saida: "2024-03-01" } })];
  await assert.rejects(service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request), archiveError(422, "record_deleted"));
  await assert.rejects(service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, request), archiveError(422, "record_deleted"));
  assert.equal(approvalRequests, 1, "nenhuma aprovação nova é criada");
  assert.deepEqual(h.promotion.executions, [], "nenhum processo ou vínculo é criado");

  h.read.records = [promotableRecord({ payload: { ve_apagado: "N", ve_data_saida: "2024-03-01" } })];
  const result = await service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, request);
  assert.equal(result.reused, false, "controle: encerrado comum aceita execução");
  assert.equal(h.promotion.executions.length, 1);
});

test("B-LEG-M14-03P P5: pedido → decisão de OUTRO administrador → execução indivisível do processo novo", async () => {
  const h = harness();
  const approvals = memoryApprovalService();
  const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => approvals, organizationScopeReader);
  const actor = adminActor();
  const request = promotionRequest();

  const { approval } = await service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request);
  assert.equal(approval.entityType, "legacy_archive_promotion");
  assert.equal(approval.status, "pending_approval");
  assert.equal(approval.requestedByUserId, USER_ADMIN);
  assert.equal(approval.pendingReason, PROMOTION_MOTIVO);
  assert.equal(approval.entityId, legacyArchivePromotionHash(PROMOTION_RECORD_ID, request.motivo, request.target), "a aprovação é vinculada a origem+destino+motivo");

  // Segregação de função na fila durável: quem pediu não decide.
  await assert.rejects(
    approvals.approve(approverContext(USER_ADMIN), approval.id, {}),
    (error: unknown) => error instanceof ApprovalError && error.reason === "self_decision",
  );
  // A rota genérica de aprovação NÃO dá a um manager poder sobre o arquivo.
  await assert.rejects(
    approvals.approve(approverContext(USER_ADMIN_APPROVER, ["manager"]), approval.id, {}),
    (error: unknown) => error instanceof ApprovalError && error.reason === "tenant_admin_required",
  );

  const decided = await approvals.approve(approverContext(), approval.id, { note: "Registro reconhecido" });
  assert.equal(decided.status, "approved");
  // Decidida há 2 h (dentro da janela de 24 h). A data efetiva tem de ser AQUELE instante, e não o
  // "agora" da execução — é o que separa "efeitos na data aprovada" de "efeitos na data do clique".
  const decidedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
  h.read.approval = approvalRecordFrom(decided, decidedAt);

  const result = await service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, request);
  assert.equal(result.reused, false);
  assert.equal(result.effectiveFrom.toISOString(), decidedAt.toISOString(), "os efeitos começam na data APROVADA");
  assert.notEqual(result.effectiveFrom.toISOString(), decided.decidedAt?.toISOString(), "não é o agora da execução");
  assert.equal(h.promotion.executions.length, 1);

  const execution = h.promotion.executions[0]!;
  assert.equal(execution.tenantId, TENANT_A);
  assert.equal(execution.historicalRecordId, PROMOTION_RECORD_ID);
  assert.equal(execution.importBatchId, PROMOTION_BATCH_ID, "o vínculo carrega o lote de importação do registro");
  assert.equal(execution.actorUserId, USER_ADMIN);
  assert.equal(execution.effectiveFrom.toISOString(), decidedAt.toISOString());
  assert.equal(execution.processInput.tenantId, TENANT_A);
  assert.equal(execution.processInput.profileId, PROMOTION_PROFILE_ID);
  assert.equal(execution.processInput.yardId, PROMOTION_YARD_ID);
  assert.equal(execution.processInput.originAuthority, "Autoridade sintética");
  assert.equal(execution.processInput.vehicleUnidentified, false);
  assert.equal(execution.processInput.createdBy, USER_ADMIN);
  const metadata = execution.metadata as unknown as Record<string, unknown>;
  assert.equal(metadata.source_table, "veiculos");
  assert.equal(metadata.historical_record_id, PROMOTION_RECORD_ID);
  assert.equal(metadata.approval_id, approval.id);
  assert.equal(metadata.target_entity_type, "impound_process");
  assert.equal(metadata.effective_from, decidedAt.toISOString());
  assert.equal(metadata.retroactive_effects, false);
  assert.equal(metadata.result, "completed");
  assert.equal(h.promotion.outcomes.length, 0, "execução aceita não registra desfecho negativo");

  // Só o solicitante executa a própria aprovação (a aprovação não é título ao portador). O estranho é
  // um TERCEIRO administrador: se fosse o aprovador, a segregação de função mascararia esta regra.
  const stranger = adminActor({ userId: USER_ADMIN_THIRD });
  await assert.rejects(
    service.executePromotion(stranger, PROMOTION_RECORD_ID, approval.id, request),
    archiveError(403, "approval_required"),
  );
  assert.equal(h.promotion.outcomes[h.promotion.outcomes.length - 1]?.outcome, "denied");
});

test("B-LEG-M14-03P P6: qualquer diferença entre o aprovado e o executado invalida a aprovação", async () => {
  const variants: ReadonlyArray<(request: LegacyPromotionRequest) => LegacyPromotionRequest> = [
    () => promotionRequest({}, "Outro motivo, mesma aparência"),
    (request) => ({ ...request, target: promotionRequest({ vehiclePlate: "XYZ9A88" }).target }),
    (request) => ({ ...request, target: promotionRequest({ yardId: PROMOTION_OTHER_YARD_ID }).target }),
    (request) => ({ ...request, target: promotionRequest({ profileId: OTHER_PROFILE_ID }).target }),
    (request) => ({ ...request, target: promotionRequest({ originAuthority: "Outra autoridade sintética" }).target }),
  ];
  for (const [index, variant] of variants.entries()) {
    const h = harness();
    const approvals = memoryApprovalService();
    const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => approvals, organizationScopeReader);
    const actor = adminActor();
    const request = promotionRequest();
    const { approval } = await service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request);
    h.read.approval = approvalRecordFrom(await approvals.approve(approverContext(), approval.id, {}));
    await assert.rejects(
      service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, variant(request)),
      archiveError(403, "approval_required"),
      `variante ${index} deveria invalidar a aprovação`,
    );
    assert.deepEqual(h.promotion.executions, [], `variante ${index} não pode criar processo`);
    assert.equal(h.promotion.outcomes[0]?.outcome, "denied");
  }
});

test("B-LEG-M14-03P P7: repetir o mesmo pedido devolve o mesmo processo; segunda aprovação é conflito", async () => {
  const h = harness();
  const approvals = memoryApprovalService();
  const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => approvals, organizationScopeReader);
  const actor = adminActor();
  const request = promotionRequest();
  const { approval } = await service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request);
  h.read.approval = approvalRecordFrom(await approvals.approve(approverContext(), approval.id, {}));

  const first = await service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, request);
  const replay = await service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, request);
  assert.equal(first.reused, false);
  assert.equal(replay.reused, true, "a repetição do MESMO pedido devolve o MESMO processo");
  assert.equal(replay.processId, first.processId);

  // Um SEGUNDO destino efetivo sobre o mesmo registro histórico é conflito explícito (409), nunca cópia.
  const secondRequest = promotionRequest({}, "Segundo pedido, outro processo");
  const second = await service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, secondRequest);
  h.read.approval = approvalRecordFrom(await approvals.approve(approverContext(), second.approval.id, {}));
  await assert.rejects(
    service.executePromotion(actor, PROMOTION_RECORD_ID, second.approval.id, secondRequest),
    archiveError(409, "promotion_already_executed"),
  );
  assert.equal(h.promotion.executions.length, 3, "as três tentativas chegaram ao repositório; só a primeira criou processo");
});

test("B-LEG-M14-03P P8: aprovação decidida pelo próprio solicitante não executa (SoD revalidada)", async () => {
  const h = harness();
  const request = promotionRequest();
  h.read.approval = {
    id: randomUUID(),
    entity_type: "legacy_archive_promotion",
    entity_id: legacyArchivePromotionHash(PROMOTION_RECORD_ID, request.motivo, request.target),
    status: "approved",
    requested_by_user_id: USER_ADMIN,
    decided_by_user_id: USER_ADMIN,
    decided_at: new Date(),
  };
  await assert.rejects(
    h.service.executePromotion(adminActor(), PROMOTION_RECORD_ID, h.read.approval.id, request),
    archiveError(403, "approval_required"),
  );
  assert.equal(h.promotion.outcomes[0]?.outcome, "denied");
  assert.deepEqual(h.promotion.executions, []);
});

test("B-LEG-M14-03P P9: a aprovação vale 24 h; depois disso o desfecho é expirado", async () => {
  const hours = PROMOTION_APPROVAL_HOURS;
  const expired = harness();
  const expiredRequest = promotionRequest();
  expired.read.approval = {
    id: randomUUID(),
    entity_type: "legacy_archive_promotion",
    entity_id: legacyArchivePromotionHash(PROMOTION_RECORD_ID, expiredRequest.motivo, expiredRequest.target),
    status: "approved",
    requested_by_user_id: USER_ADMIN,
    decided_by_user_id: USER_ADMIN_APPROVER,
    decided_at: new Date(Date.now() - (hours * 60 * 60 * 1000 + 60_000)),
  };
  await assert.rejects(
    expired.service.executePromotion(adminActor(), PROMOTION_RECORD_ID, expired.read.approval.id, expiredRequest),
    archiveError(403, "approval_required"),
  );
  assert.equal(expired.promotion.outcomes[0]?.outcome, "expired", "expirada é registrada como expirada, não como negação");
  assert.deepEqual(expired.promotion.executions, []);

  // Dentro da janela (1 h antes do fim) a mesma aprovação executa.
  const valid = harness();
  const validRequest = promotionRequest();
  valid.read.approval = {
    id: randomUUID(),
    entity_type: "legacy_archive_promotion",
    entity_id: legacyArchivePromotionHash(PROMOTION_RECORD_ID, validRequest.motivo, validRequest.target),
    status: "approved",
    requested_by_user_id: USER_ADMIN,
    decided_by_user_id: USER_ADMIN_APPROVER,
    decided_at: new Date(Date.now() - (hours * 60 * 60 * 1000 - 60_000)),
  };
  const executed = await valid.service.executePromotion(adminActor(), PROMOTION_RECORD_ID, valid.read.approval.id, validRequest);
  assert.equal(executed.reused, false);
});

test("B-LEG-M14-03P P10: pendente, reprovada, inexistente ou de outra entidade não executa", async () => {
  const request = promotionRequest();
  const entityId = legacyArchivePromotionHash(PROMOTION_RECORD_ID, request.motivo, request.target);
  const cases: ReadonlyArray<Partial<{ status: string; entity_type: string; decided_at: Date | null; decided_by_user_id: string | null }>> = [
    { status: "pending_approval", decided_at: null, decided_by_user_id: null },
    { status: "rejected", decided_at: new Date(), decided_by_user_id: USER_ADMIN_APPROVER },
    { entity_type: "legacy_archive_export" },
  ];
  for (const overrides of cases) {
    const h = harness();
    const approvalId = randomUUID();
    h.read.approval = {
      id: approvalId,
      entity_type: "legacy_archive_promotion",
      entity_id: entityId,
      status: "approved",
      requested_by_user_id: USER_ADMIN,
      decided_by_user_id: USER_ADMIN_APPROVER,
      decided_at: new Date(),
      ...overrides,
    };
    await assert.rejects(
      h.service.executePromotion(adminActor(), PROMOTION_RECORD_ID, approvalId, request),
      archiveError(403, "approval_required"),
      `caso ${JSON.stringify(overrides)}`,
    );
    assert.deepEqual(h.promotion.executions, []);
  }
  // Aprovação inexistente (ou de outra organização): o mesmo 403, sem revelar existência.
  const missing = harness();
  await assert.rejects(
    missing.service.executePromotion(adminActor(), PROMOTION_RECORD_ID, randomUUID(), request),
    archiveError(403, "approval_required"),
  );
});

test("B-LEG-M14-03P P11: sem retroatividade — o processo nasce em remoção e o evento é ato de hoje", async () => {
  const h = harness();
  const approvals = memoryApprovalService();
  const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => approvals, organizationScopeReader);
  const actor = adminActor();
  const request = promotionRequest();
  const before = Date.now();
  const { approval } = await service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request);
  const decided = await approvals.approve(approverContext(), approval.id, {});
  const decidedAt = new Date(Date.now() - 90 * 60 * 1000);
  h.read.approval = approvalRecordFrom(decided, decidedAt);
  await service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, request);

  const execution = h.promotion.executions[0]!;
  const payload = execution.processInput.openingEvent.payload as unknown as Record<string, unknown>;
  assert.equal(payload.from, null);
  assert.equal(payload.to, "IN_REMOVAL", "o processo novo nasce EM REMOÇÃO, nunca já recebido");
  assert.equal(payload.reason, "legacy_promotion");
  const occurredAt = execution.processInput.openingEvent.occurredAt;
  assert.ok(occurredAt.getTime() >= before - 1000 && occurredAt.getTime() <= Date.now() + 1000, "o evento é de HOJE");
  assert.notEqual(occurredAt.toISOString(), HISTORICAL_BUSINESS_DATE, "não fabrica custódia antiga");
  assert.equal("enteredAt" in execution.processInput, false, "sem recepção retroativa: a diária só corre a partir de recepção futura");
  assert.notEqual(execution.effectiveFrom.toISOString(), HISTORICAL_BUSINESS_DATE, "a data efetiva é a aprovada, não a do registro histórico");
  assert.equal(execution.effectiveFrom.toISOString(), decidedAt.toISOString(), "a data efetiva é exatamente a data da decisão aprovada");
  const metadata = execution.metadata as unknown as Record<string, unknown>;
  assert.equal(metadata.retroactive_effects, false);
});

test("B-LEG-M14-03P P12: a execução não reescreve nem carrega o registro histórico", async () => {
  const h = harness();
  const approvals = memoryApprovalService();
  const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => approvals, organizationScopeReader);
  const actor = adminActor();
  const request = promotionRequest();
  const pristine = structuredClone(h.read.records[0]!);
  const { approval } = await service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request);
  h.read.approval = approvalRecordFrom(await approvals.approve(approverContext(), approval.id, {}));
  await service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, request);

  assert.deepEqual(h.read.records[0], pristine, "o registro histórico fica intacto");
  assert.deepEqual(h.read.calls.filter((call) => !call.startsWith("find:")), [], "o porto de leitura do arquivo só é lido");
  const execution = h.promotion.executions[0]!;
  assert.equal("payload" in execution, false, "a execução não recebe o payload histórico");
  const serialized = JSON.stringify(execution.processInput);
  assert.equal(serialized.includes("v_placa"), false, "campo do sistema velho não entra no processo novo");
  assert.equal(serialized.includes(HISTORICAL_BUSINESS_DATE), false, "a data do fato antigo não vira data do processo");
});

test("B-LEG-M14-03P P13: perfil ou pátio fora do escopo do ator responde o mesmo 404 de inexistente", async () => {
  const accessScopes: UserAccessScopeReader = {
    async listByUserForTenant() {
      return [{ scope_type: "YARD", yard_id: PROMOTION_OTHER_YARD_ID }];
    },
  };
  const outside = harness({ accessScopes });
  await assert.rejects(
    outside.service.requestPromotionApproval(adminActor(), PROMOTION_RECORD_ID, promotionRequest()),
    archiveError(404, "not_found"),
  );
  assert.deepEqual(outside.promotion.executions, []);

  const inside = harness({ accessScopes });
  const request = promotionRequest({ yardId: PROMOTION_OTHER_YARD_ID });
  const { approval } = await inside.service.requestPromotionApproval(adminActor(), PROMOTION_RECORD_ID, request);
  assert.equal(approval.status, "pending_approval");
});

test("B-LEG-M14-03P P14: o pedido é validado fail-closed e reusa os validadores do domínio vivo", () => {
  const parsed = parseLegacyPromotionRequest({ screen: "yard", record_id: PROMOTION_RECORD_ID, motivo: PROMOTION_MOTIVO, target: { profile_id: PROMOTION_PROFILE_ID, yard_id: PROMOTION_YARD_ID, vehicle_plate: PROMOTION_PLATE, vehicle_unidentified: false, origin_authority: "Autoridade sintética" } });
  assert.equal(parsed.motivo, PROMOTION_MOTIVO);
  assert.equal(parsed.target.vehiclePlate, PROMOTION_PLATE);
  assert.equal(parsed.target.profileId, PROMOTION_PROFILE_ID);
  assert.equal(parsed.target.vehicleUnidentified, false);

  const invalid: ReadonlyArray<{ readonly body: Record<string, unknown>; readonly reason: string }> = [
    { body: { screen: "people", motivo: PROMOTION_MOTIVO, target: {} }, reason: "screen_invalid" },
    { body: { screen: "yard", motivo: "   ", target: {} }, reason: "motivo_required" },
    { body: { screen: "yard", motivo: "a".repeat(1001), target: {} }, reason: "motivo_required" },
    { body: { screen: "yard", motivo: PROMOTION_MOTIVO }, reason: "target_required" },
    // O reason ORIGINAL do domínio vivo é preservado (a resposta não mistura os dois contratos).
    { body: { screen: "yard", motivo: PROMOTION_MOTIVO, target: {} }, reason: "vehicle_identifier_required" },
    { body: { screen: "yard", motivo: PROMOTION_MOTIVO, target: { vehicle_plate: PROMOTION_PLATE } }, reason: "required_field" },
    { body: { screen: "yard", motivo: PROMOTION_MOTIVO, target: { profile_id: "nao-e-uuid", vehicle_plate: PROMOTION_PLATE, origin_authority: "Autoridade sintética" } }, reason: "invalid_uuid" },
    { body: { screen: "yard", motivo: PROMOTION_MOTIVO, target: { profile_id: PROMOTION_PROFILE_ID, vehicle_plate: PROMOTION_PLATE } }, reason: "required_field" },
  ];
  for (const item of invalid) {
    assert.throws(
      () => parseLegacyPromotionRequest(item.body),
      (error: unknown) =>
        error instanceof LegacyArchivePromotionValidationError &&
        error.reason === item.reason &&
        error.statusCode === 400 &&
        error.code === "LEGACY_ARCHIVE_PROMOTION_INVALID",
      `esperava ${item.reason} para ${JSON.stringify(item.body).slice(0, 120)}`,
    );
  }

  // Identidade mínima do domínio vivo: sem placa/chassi/Renavam, ou é não identificado COM justificativa.
  const noIdentifier = { screen: "yard", motivo: PROMOTION_MOTIVO, target: { profile_id: PROMOTION_PROFILE_ID, origin_authority: "Autoridade sintética" } };
  assert.throws(
    () => parseLegacyPromotionRequest(noIdentifier),
    (error: unknown) => error instanceof LegacyArchivePromotionValidationError && error.reason === "vehicle_identifier_required" && error.statusCode === 400,
  );
  assert.throws(
    () => parseLegacyPromotionRequest({ screen: "yard", motivo: PROMOTION_MOTIVO, target: { profile_id: PROMOTION_PROFILE_ID, origin_authority: "Autoridade sintética", vehicle_unidentified: true } }),
    (error: unknown) => error instanceof LegacyArchivePromotionValidationError && error.reason === "unidentified_reason_required",
  );
  assert.doesNotThrow(() => parseLegacyPromotionRequest({ screen: "yard", motivo: PROMOTION_MOTIVO, target: { profile_id: PROMOTION_PROFILE_ID, origin_authority: "Autoridade sintética", vehicle_unidentified: true, unidentified_reason: "Placa ilegível no registro antigo" } }));
});

test("B-LEG-M14-03P P14b: o id da fila durável não é validado como UUID (o adaptador em memória é runtime suportado)", () => {
  // Em banco o id é UUID; em `CORE_SAAS_PERSISTENCE=memory` a fila gera `approval_<hex>`. Exigir UUID
  // fecharia o fluxo inteiro nesse runtime — foi assim que o R1 do HTTP achou este defeito.
  assert.equal(parseLegacyPromotionApprovalId("approval_0f2c1a9b7e6d4c6a0f2c1a9b7e6d4c6a"), "approval_0f2c1a9b7e6d4c6a0f2c1a9b7e6d4c6a");
  const uuid = randomUUID();
  assert.equal(parseLegacyPromotionApprovalId(uuid), uuid, "o UUID do banco continua aceito");
  for (const invalid of ["", "   ", undefined, null, 42, "a".repeat(129)]) {
    assert.throws(
      () => parseLegacyPromotionApprovalId(invalid),
      (error: unknown) => error instanceof LegacyArchivePromotionValidationError && error.statusCode === 400,
      `esperava 400 para ${JSON.stringify(invalid)}`,
    );
  }
  // O registro histórico continua UUID: é id de tabela do arquivo, não de fila.
  assert.equal(parseLegacyPromotionRecordId(PROMOTION_RECORD_ID), PROMOTION_RECORD_ID);
  assert.throws(
    () => parseLegacyPromotionRecordId("nao-e-uuid"),
    (error: unknown) => error instanceof LegacyArchivePromotionValidationError && error.reason === "invalid_uuid",
  );
});
test("B-LEG-M14-03P P15: os metadados da promoção seguem a allowlist de auditoria", () => {
  const metadata = legacyArchivePromotionMetadata({
    sourceTable: "veiculos",
    historicalRecordId: PROMOTION_RECORD_ID,
    approvalId: randomUUID(),
    targetEntityType: "impound_process",
    targetEntityId: randomUUID(),
    effectiveFrom: new Date("2026-12-03T10:00:00.000Z"),
    result: "completed",
  });
  assert.deepEqual(Object.keys(metadata).sort(), [
    "approval_id", "effective_from", "historical_record_id", "result", "retroactive_effects",
    "screen", "source_table", "target_entity_id", "target_entity_type",
  ]);
  const serialized = JSON.stringify(metadata);
  for (const forbidden of ["token", "path", "bucket", "storage_key", "base64", "tenant_id", "payload", PROMOTION_PLATE, "v_placa"]) {
    assert.equal(serialized.includes(forbidden), false, `${forbidden} não pode aparecer na auditoria`);
  }
});

test("B-LEG-M14-03P P16: falha na execução é registrada como falha e propaga (nunca vira aceite)", async () => {
  const h = harness();
  const approvals = memoryApprovalService();
  const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => approvals, organizationScopeReader);
  const actor = adminActor();
  const request = promotionRequest();
  const { approval } = await service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, request);
  h.read.approval = approvalRecordFrom(await approvals.approve(approverContext(), approval.id, {}));
  h.promotion.failNext = new Error("falha sintética de execução");
  await assert.rejects(
    service.executePromotion(actor, PROMOTION_RECORD_ID, approval.id, request),
    /falha sintética de execução/,
  );
  assert.equal(h.promotion.outcomes[0]?.outcome, "failed");
  assert.equal((h.promotion.outcomes[0]?.metadata as unknown as Record<string, unknown>).result, "failed");
});

test("promoção recusa pátio inexistente ou de outra organização antes de pedir aprovação", async () => {
  const h = harness();
  let requests = 0;
  h.promotion.yardExists = async () => false;
  const approvals = memoryApprovalService();
  const original = approvals.request.bind(approvals);
  approvals.request = async (...args) => { requests++; return original(...args); };
  const service = new LegacyArchivePromotionService(h.read, h.promotion, async () => approvals, organizationScopeReader);
  for (const yardId of [randomUUID(), PROMOTION_OTHER_YARD_ID]) {
    await assert.rejects(service.requestPromotionApproval(adminActor(), PROMOTION_RECORD_ID, promotionRequest({ yardId })), archiveError(404, "not_found"));
  }
  assert.equal(requests, 0);
});
