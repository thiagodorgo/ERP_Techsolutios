// B-GRV-CARGA-EXCLUIDOS · F6 · T-16 (CA-15) — `incluir: só outro administrador aprova`.
// Em memória, pelas portas REAIS (rotas → controller → serviço) com repositórios injetados:
//  · decisão legítima versus pedido alterado depois da aprovação e aprovação vencida;
//  · ausência de uma das QUATRO chaves (plano :322) fecha a rota ANTES do serviço;
//  · diferença FATUAL entre um e dois administradores ativos da organização (decisoes-dono.md:2683):
//    a mesma aprovação autoaprovada só executa enquanto o solicitante for o ÚNICO administrador ativo;
//  · o modo antigo recusa os casos da F6 (use_include_in_yard) e o modo novo recusa encerrado comum.
// Tudo sintético: nenhum dado real de pessoa, placa, CPF ou valor.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { HistoricalRecord } from "@prisma/client";
import { legacyArchiveInclusionApprovalReference, legacyArchiveInclusionHash } from "../src/modules/legacy-archive/legacy-archive.audit.js";
import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import { InMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";
import type {
  InclusionExecutionInput,
  LegacyArchiveInclusionContextReader,
  LegacyArchiveInclusionFactsReader,
  LegacyArchiveInclusionRepository,
  LegacyArchivePromotionRepository,
  PromotionExecutionInput,
  PromotionExecutionResult,
} from "../src/modules/legacy-archive/legacy-archive-promotion.repository.js";
import { LegacyArchivePromotionService } from "../src/modules/legacy-archive/legacy-archive-promotion.service.js";
import { IncludeInYardIdentityConflictError, LegacyArchivePromotionConflictError } from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";
import { parseLegacyIncludeInYardRequest } from "../src/modules/legacy-archive/legacy-archive-promotion.validators.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import {
  M01_STATUS_CSV_HEADER,
  compileM01StatusMap,
  parseM01Delimited,
} from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { FakeLegacyArchiveRepository, historicalRecord } from "./legacy-archive-test-support.js";

const ALL_KEYS = "legacy_archive:read,legacy_archive:read_yard,legacy_archive:promote,impound:create";
const MISSING_ONE_KEY = [
  "legacy_archive:read,legacy_archive:read_yard,legacy_archive:promote",
  "legacy_archive:read,legacy_archive:read_yard,impound:create",
  "legacy_archive:read,legacy_archive:promote,impound:create",
  "legacy_archive:read_yard,legacy_archive:promote,impound:create",
];
const YARD_ID = "60000000-0000-4000-8000-000000000011";
const PROFILE_ID = "50000000-0000-4000-8000-000000000011";
const BATCH_ID = "70000000-0000-4000-8000-000000000011";
const PLATE = "ABC1D23";
const ENTRY_DATE = "2026-12-01";
const YARD_TIME_ZONE = "America/Sao_Paulo";

class FakeInclusionRepository
  implements LegacyArchivePromotionRepository, LegacyArchiveInclusionRepository, LegacyArchiveInclusionFactsReader
{
  readonly executions: InclusionExecutionInput[] = [];
  readonly outcomes: Array<{ readonly approvalId?: string; readonly outcome: string }> = [];
  activeAdminIds: string[] = [];
  identityConflict?: IncludeInYardIdentityConflictError;
  yardTimezone: string | null = YARD_TIME_ZONE;
  private readonly completedHashByApproval = new Map<string, string>();
  private readonly done = new Map<string, { readonly hash: string; readonly processId: string }>();
  private sequence = 0;

  async yardExists(): Promise<boolean> {
    return true;
  }

  async executePromotion(_tenantId: string, _input: PromotionExecutionInput): Promise<PromotionExecutionResult> {
    throw new Error("closed_record path not used in T-16");
  }

  async recordPromotionOutcome(
    _tenantId: string,
    input: { approvalId?: string; actorUserId: string; outcome: "denied" | "expired" | "failed"; metadata: unknown },
  ): Promise<void> {
    this.outcomes.push({ approvalId: input.approvalId, outcome: input.outcome });
  }

  // Modela as duas regras de uso único da porta atômica: replay do MESMO pedido devolve o MESMO
  // processo; pedido diferente sobre o mesmo registro é conflito explícito.
  async executeInclusion(_tenantId: string, input: InclusionExecutionInput): Promise<PromotionExecutionResult> {
    if (this.identityConflict) throw this.identityConflict;
    this.executions.push(input);
    const hash = legacyArchiveInclusionHash(input.historicalRecordId, input.request);
    const existing = this.done.get(input.historicalRecordId);
    if (existing) {
      if (existing.hash === hash) return { processId: existing.processId, reused: true };
      throw new LegacyArchivePromotionConflictError();
    }
    this.sequence += 1;
    const processId = `81000000-0000-4000-8000-0000000000${String(this.sequence).padStart(2, "0")}`;
    this.done.set(input.historicalRecordId, { hash, processId });
    this.completedHashByApproval.set(input.approval.id, hash);
    return { processId, reused: false };
  }

  async listActiveOrganizationAdminIds(): Promise<readonly string[]> {
    return this.activeAdminIds;
  }

  async findTargetYardTimezone(_tenantId: string, yardId: string, profileId: string): Promise<string | null> {
    return yardId === YARD_ID && profileId === PROFILE_ID ? this.yardTimezone : null;
  }

  setCompletedInclusionHash(approvalId: string, hash: string) {
    this.completedHashByApproval.set(approvalId, hash);
  }

  async findCompletedInclusionHash(_tenantId: string, approvalId: string): Promise<string | null> {
    return this.completedHashByApproval.get(approvalId) ?? null;
  }
}

function inclusionRecord(id: string, tenantId: string, overrides: Partial<HistoricalRecord> = {}): HistoricalRecord {
  return historicalRecord({
    id,
    tenant_id: tenantId,
    source_system: "patio_legacy",
    source_table: "veiculos",
    record_class: "historical",
    period_state: "undetermined",
    payload_schema_version: "veiculos@2",
    import_batch_id: BATCH_ID,
    payload: {
      ve_apagado: "S",
      ve_status: "9",
      ve_confirmado: "S",
      ve_data_entrada: "2026-12-01",
      ve_patio: "1",
      ve_empresa: "1",
    },
    ...overrides,
  });
}

test("T-16 incluir: só outro administrador aprova", async (t) => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, approvalModule] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/work-orders/approval.service.js"),
  ]);
  approvalModule.resetApprovalRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: ["patios"] });
  const requester = core.createUser({ tenantId: tenant.id, name: "Administrador solicitante", email: "solicitante@example.invalid", roles: ["tenant_admin"] });
  const approver = core.createUser({ tenantId: tenant.id, name: "Outro administrador", email: "aprovador@example.invalid", roles: ["tenant_admin"] });

  const excludedRecordId = randomUUID();
  const secondExcludedRecordId = randomUUID();
  const closedRecordId = randomUUID();
  const waitingWithExitRecordId = randomUUID();
  const read = new FakeLegacyArchiveRepository();
  read.records = [
    inclusionRecord(excludedRecordId, tenant.id, { source_key: "42" }),
    inclusionRecord(secondExcludedRecordId, tenant.id, { source_key: "24" }),
    inclusionRecord(waitingWithExitRecordId, tenant.id, {
      source_key: "51",
      period_state: "closed",
      payload: {
        ve_apagado: "N",
        ve_status: "9",
        ve_confirmado: "S",
        ve_data_entrada: "2026-12-01",
        ve_data_saida: "2026-12-03",
        ve_patio: "1",
        ve_empresa: "1",
      },
    }),
    inclusionRecord(closedRecordId, tenant.id, {
      source_key: "77",
      period_state: "closed",
      payload: {
        ve_apagado: "N",
        ve_status: "6",
        ve_confirmado: "S",
        ve_data_entrada: "2026-12-01",
        ve_data_saida: "2026-12-03",
        ve_patio: "1",
        ve_empresa: "1",
      },
    }),
  ];
  const repo = new FakeInclusionRepository();
  repo.activeAdminIds = [requester.id, approver.id];
  const approvals: ApprovalService = new ApprovalService(
    new InMemoryApprovalRepository(),
    undefined,
    undefined,
    (actor, approval) => promotionService.canSelfApproveInclusion(actor, approval),
  );

  // Contexto M01 real (o mesmo mapa de estados da carga) para recalcular a decisão sobre a ficha.
  const statusMap = compileM01StatusMap(parseM01Delimited(
    readFileSync(new URL("../docs/migracao-legado/m01/estados.csv", import.meta.url), "utf8"),
    M01_STATUS_CSV_HEADER,
  ));
  const contextReader: LegacyArchiveInclusionContextReader = {
    load: async () => ({
      decisionContext: {
        statusMap,
        yardMap: new Map([["1", YARD_ID]]),
        testYardKeys: new Set(["2"]),
        branchMap: new Map([["1", randomUUID()]]),
        ceiling: "2026-12-27",
      },
      projectionContext: {
        statusMap,
        yardMap: new Map([["1", YARD_ID]]),
        testYardKeys: new Set(["2"]),
        branchMap: new Map(),
        profileByYardMap: new Map(),
        originAuthorityMap: new Map(),
        excludedSignals: new Map(),
        cutoverDate: "2026-12-27",
      },
    }),
  };

  let approverHasYardScope = true;
  const promotionService = new LegacyArchivePromotionService(
    read,
    repo,
    async () => approvals,
    {
      listByUserForTenant: async (userId) =>
        userId === approver.id && !approverHasYardScope
          ? [{ scope_type: "YARD", yard_id: "60000000-0000-4000-8000-000000000012" }]
          : [{ scope_type: "ORGANIZATION" }],
    },
    { facts: repo, context: contextReader },
  );
  const archiveService = new LegacyArchiveService(read, async () => approvals);
  let promotionResolverCalls = 0;
  const app = createApp(new MemoryCoreSaasAdapter(core), {
    resolveLegacyArchiveService: async () => archiveService,
    resolveLegacyArchivePromotionService: async () => {
      promotionResolverCalls += 1;
      return promotionService;
    },
  });
  const server = app.listen(0);
  const baseUrl = await baseUrlOf(server);
  const adminHeaders = {
    "x-tenant-id": tenant.id,
    "x-user-id": requester.id,
    "x-role": "tenant_admin",
    "x-permissions": ALL_KEYS,
    "content-type": "application/json",
  };
  const includeBody = (overrides: Record<string, unknown> = {}) => ({
    mode: "include_in_yard",
    screen: "yard",
    record_id: excludedRecordId,
    motivo: "Veículo conferido no pátio",
    entry_date: ENTRY_DATE,
    target: {
      profile_id: PROFILE_ID,
      yard_id: YARD_ID,
      vehicle_plate: PLATE,
      vehicle_unidentified: false,
      origin_authority: "Órgão sintético",
    },
    ...overrides,
  });

  try {
    const post = (path: string, payload: unknown, headers: Record<string, string> = adminHeaders) =>
      fetch(`${baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(payload) });
    const requestPath = "/api/v1/approvals/legacy-archive-promotions";
    const executePath = (recordId: string) => `/api/v1/legacy-archive/records/${recordId}/promotions`;

    await t.test("as quatro chaves fecham as duas entradas antes do serviço (plano :322)", async () => {
      for (const permissions of MISSING_ONE_KEY) {
        const headers = { ...adminHeaders, "x-permissions": permissions };
        for (const send of [
          () => post(requestPath, includeBody(), headers),
          () => post(executePath(excludedRecordId), includeBody({ approval_id: randomUUID() }), headers),
        ]) {
          const callsBefore = promotionResolverCalls;
          const response = await send();
          assert.equal(response.status, 403, `faltando chave (${permissions}) a rota fecha`);
          assert.equal(promotionResolverCalls, callsBefore, `a chave ausente (${permissions}) é recusada PELO GATE`);
        }
      }
      assert.equal(repo.executions.length, 0);
    });

    await t.test("papel de plataforma é recusado (403) nas duas entradas", async () => {
      for (const send of [
        () => post(requestPath, includeBody(), { ...adminHeaders, "x-role": "platform_admin" }),
        () => post(executePath(excludedRecordId), includeBody({ approval_id: randomUUID() }), { ...adminHeaders, "x-role": "platform_admin" }),
      ]) {
        const response = await send();
        assert.equal(response.status, 403, await response.text());
      }
      assert.equal(repo.executions.length, 0);
    });

    await t.test("decisão legítima de OUTRO administrador executa a inclusão e o replay devolve o mesmo processo", async () => {
      const requested = await post(requestPath, includeBody());
      const requestedBody = (await requested.json()) as { data: { approval: { id: string; entity_type: string; status: string } } };
      assert.equal(requested.status, 201, JSON.stringify(requestedBody));
      assert.equal(requestedBody.data.approval.entity_type, "legacy_archive_promotion");
      assert.equal(requestedBody.data.approval.status, "pending_approval");
      const approvalId = requestedBody.data.approval.id;

      // Executar ANTES da decisão → 403 (a aprovação não carrega poder antigo).
      const beforeDecision = await post(executePath(excludedRecordId), includeBody({ approval_id: approvalId }));
      assert.equal(beforeDecision.status, 403, await beforeDecision.text());
      assert.equal(repo.executions.length, 0);

      const decided = await approvals.approve(
        {
          tenantId: tenant.id,
          userId: approver.id,
          roles: ["tenant_admin"],
          permissions: ["legacy_archive:read", "legacy_archive:read_yard"],
        },
        approvalId,
        { note: "Veículo confirmado no pátio" },
      );
      read.approval = {
        id: decided.id,
        entity_type: decided.entityType,
        entity_id: decided.entityId,
        status: decided.status,
        requested_by_user_id: decided.requestedByUserId,
        decided_by_user_id: decided.decidedByUserId ?? null,
        decided_at: decided.decidedAt ?? null,
      };
      // A aprovação nasceu vinculada ao hash que distingue o modo e todos os campos aprovados.
      const parsed = parseLegacyIncludeInYardRequest(includeBody(), { yardTimeZone: YARD_TIME_ZONE });
      assert.equal(decided.entityId, legacyArchiveInclusionApprovalReference(excludedRecordId, parsed));

      const executed = await post(executePath(excludedRecordId), includeBody({ approval_id: approvalId }));
      const executedBody = (await executed.json()) as { data: { process_id: string; effective_from: string; reused: boolean } };
      assert.equal(executed.status, 201, JSON.stringify(executedBody));
      assert.equal(executedBody.data.reused, false);
      assert.equal(executedBody.data.effective_from, decided.decidedAt?.toISOString());
      assert.match(executedBody.data.process_id, /^[0-9a-f-]{36}$/);
      // Allowlist da resposta pública (plano :194 item h): nem placa, nem dado interno.
      for (const forbidden of ["tenant_id", "source_key", PLATE]) {
        assert.equal(JSON.stringify(executedBody).includes(forbidden), false, `${forbidden} não pode aparecer na resposta`);
      }

      assert.equal(repo.executions.length, 1);
      const execution = repo.executions[0]!;
      assert.equal(execution.historicalRecordId, excludedRecordId);
      assert.equal(execution.request.mode, "include_in_yard");
      assert.equal(execution.request.entryDate, ENTRY_DATE);
      assert.equal(execution.decision.kind, "excluded", "a elegibilidade recalcula a decisão da carga");
      assert.equal(execution.approval.requesterUserId, requester.id);
      assert.equal(execution.approval.approverUserId, approver.id);
      assert.equal(execution.actorScope.organizationWide, true);
      assert.equal(execution.projectionContext.cutoverDate, "2026-12-27");

      // Repetir o MESMO pedido devolve o MESMO processo (CA-16: idempotência pela porta atômica).
      const replay = await post(executePath(excludedRecordId), includeBody({ approval_id: approvalId }));
      assert.equal(replay.status, 200);
      const replayBody = (await replay.json()) as { data: { process_id: string; reused: boolean } };
      assert.equal(replayBody.data.reused, true);
      assert.equal(replayBody.data.process_id, executedBody.data.process_id);
    });

    await t.test("o 409 inclui os dados do processo somente quando a porta os autoriza", async () => {
      const approvalId = read.approval!.id;
      const processId = randomUUID();
      const enteredAt = new Date("2026-12-01T03:00:00Z");
      try {
        repo.identityConflict = new IncludeInYardIdentityConflictError(processId, {
          yardName: "Pátio sintético", status: "RECEPTION", enteredAt,
        });
        const visible = await post(executePath(excludedRecordId), includeBody({ approval_id: approvalId }));
        assert.equal(visible.status, 409);
        assert.deepEqual(((await visible.json()) as { error: { existing_process: unknown } }).error.existing_process, {
          process_id: processId, yard_name: "Pátio sintético", status: "RECEPTION", entered_at: enteredAt.toISOString(),
        });

        repo.identityConflict = new IncludeInYardIdentityConflictError();
        const opaque = await post(executePath(excludedRecordId), includeBody({ approval_id: approvalId }));
        assert.equal(opaque.status, 409);
        const { error } = (await opaque.json()) as { error: { reason: string; existing_process?: unknown } };
        assert.equal(error.reason, "open_process_same_identity");
        assert.equal(error.existing_process, undefined);
      } finally {
        repo.identityConflict = undefined;
      }
    });

    await t.test("pedido alterado depois da aprovação é recusado sem executar", async () => {
      const approvalId = read.approval!.id;
      const executionsBefore = repo.executions.length;
      for (const altered of [
        includeBody({ approval_id: approvalId, motivo: "Motivo trocado depois da aprovação" }),
        includeBody({ approval_id: approvalId, entry_date: "2026-11-30" }),
        includeBody({
          approval_id: approvalId,
          target: { ...(includeBody().target as object), vehicle_plate: "DEF1A23" },
        }),
      ]) {
        const response = await post(executePath(excludedRecordId), altered);
        assert.equal(response.status, 403);
        assert.equal(((await response.json()) as { error: { reason: string } }).error.reason, "approval_required");
      }
      assert.equal(repo.executions.length, executionsBefore, "pedido alterado não chega à porta atômica");
      assert.ok(repo.outcomes.some((outcome) => outcome.outcome === "denied"));
    });

    await t.test("o alcance atual do aprovador é revalidado antes de executar", async () => {
      const executionsBefore = repo.executions.length;
      approverHasYardScope = false;
      try {
        const response = await post(executePath(excludedRecordId), includeBody({ approval_id: read.approval!.id }));
        assert.equal(response.status, 403, await response.text());
        assert.equal(repo.executions.length, executionsBefore);
      } finally {
        approverHasYardScope = true;
      }
    });

    await t.test("a aprovação já usada em outro ato é recusada", async () => {
      const approval = read.approval!;
      const executionsBefore = repo.executions.length;
      repo.setCompletedInclusionHash(approval.id, "hash-de-outro-ato");
      try {
        const response = await post(executePath(excludedRecordId), includeBody({ approval_id: approval.id }));
        assert.equal(response.status, 403, await response.text());
        assert.equal(repo.executions.length, executionsBefore);
      } finally {
        repo.setCompletedInclusionHash(
          approval.id,
          legacyArchiveInclusionHash(excludedRecordId, parseLegacyIncludeInYardRequest(includeBody(), { yardTimeZone: YARD_TIME_ZONE })),
        );
      }
    });

    await t.test("a solicitação recusa perfil inexistente antes de criar a aprovação", async () => {
      const body = includeBody();
      const response = await post(requestPath, {
        ...body,
        target: { ...(body.target as object), profile_id: randomUUID() },
      });
      const payload = (await response.json()) as { error: { reason: string } };
      assert.equal(response.status, 404, JSON.stringify(payload));
      assert.equal(payload.error.reason, "not_found");
    });

    await t.test("aprovação vencida (24 h) é recusada como expirada", async () => {
      const saved = read.approval!;
      read.approval = { ...saved, decided_at: new Date(Date.now() - 25 * 60 * 60 * 1000) };
      const response = await post(executePath(excludedRecordId), includeBody({ approval_id: saved.id }));
      assert.equal(response.status, 403);
      assert.equal(((await response.json()) as { error: { reason: string } }).error.reason, "approval_required");
      assert.ok(repo.outcomes.some((outcome) => outcome.outcome === "expired"));
      read.approval = saved;
    });

    // decisoes-dono.md:2683 — "UM ADMINISTRADOR SÓ: Ele inclui sozinho enquanto for o único".
    // A MESMA aprovação autoaprovada muda de destino só pelo FATO DO SERVIDOR (contagem de admins
    // ativos da organização inteira, antes do filtro de pátio).
    const selfApprovedRow = () => {
      const parsed = parseLegacyIncludeInYardRequest(
        includeBody({ record_id: secondExcludedRecordId }),
        { yardTimeZone: YARD_TIME_ZONE },
      );
      return {
        id: randomUUID(),
        entity_type: "legacy_archive_promotion",
        entity_id: legacyArchiveInclusionApprovalReference(secondExcludedRecordId, parsed),
        status: "approved",
        requested_by_user_id: requester.id,
        decided_by_user_id: requester.id,
        decided_at: new Date(),
      };
    };

    await t.test("administrador único consegue decidir a solicitação durável de inclusão", async () => {
      repo.activeAdminIds = [requester.id];
      const requested = await post(requestPath, includeBody({ record_id: secondExcludedRecordId }));
      const payload = (await requested.json()) as { data: { approval: { id: string } } };
      assert.equal(requested.status, 201, JSON.stringify(payload));
      const actor = {
        tenantId: tenant.id,
        userId: requester.id,
        roles: ["tenant_admin"],
        permissions: ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:promote", "impound:create"],
      } as const;
      const decide = () => approvals.approve(actor, payload.data.approval.id, { note: "Veículo confirmado no pátio" });
      repo.activeAdminIds = [requester.id, approver.id];
      await assert.rejects(decide, { reason: "self_decision" });
      assert.equal((await approvals.get(actor, payload.data.approval.id)).status, "pending_approval");
      repo.activeAdminIds = [requester.id];
      const decision = await decide();
      assert.equal(decision.status, "approved");
      assert.equal(decision.decidedByUserId, requester.id);
    });

    await t.test("administrador ÚNICO ativo aprova o próprio pedido no modo novo", async () => {
      repo.activeAdminIds = [requester.id];
      read.approval = selfApprovedRow();
      const executionsBefore = repo.executions.length;
      const response = await post(
        executePath(secondExcludedRecordId),
        includeBody({ record_id: secondExcludedRecordId, approval_id: read.approval.id }),
      );
      assert.equal(response.status, 201, await response.text());
      assert.equal(repo.executions.length, executionsBefore + 1);
      const execution = repo.executions[repo.executions.length - 1]!;
      assert.equal(execution.approval.approverUserId, requester.id);
      assert.equal(execution.approval.requesterUserId, requester.id);
    });

    await t.test("com DOIS administradores ativos a mesma autoaprovação é recusada", async () => {
      repo.activeAdminIds = [requester.id, approver.id];
      read.approval = selfApprovedRow();
      const executionsBefore = repo.executions.length;
      const response = await post(
        executePath(secondExcludedRecordId),
        includeBody({ record_id: secondExcludedRecordId, approval_id: read.approval.id }),
      );
      assert.equal(response.status, 403);
      assert.equal(((await response.json()) as { error: { reason: string } }).error.reason, "approval_required");
      assert.equal(repo.executions.length, executionsBefore, "autoaprovação com dois administradores não executa");
      assert.ok(repo.outcomes.some((outcome) => outcome.outcome === "denied"));
    });

    await t.test("o modo antigo recusa os casos da F6 e o modo novo recusa encerrado comum", async () => {
      const closedBody = {
        screen: "yard",
        record_id: excludedRecordId,
        motivo: "Promoção comum sobre ficha da inclusão",
        target: { profile_id: PROFILE_ID, yard_id: YARD_ID, vehicle_plate: PLATE, vehicle_unidentified: false, origin_authority: "Órgão sintético" },
      };
      for (const recordId of [excludedRecordId, waitingWithExitRecordId]) {
        const body = { ...closedBody, record_id: recordId };
        for (const response of [
          await post(requestPath, body),
          await post(executePath(recordId), { ...body, approval_id: randomUUID() }),
        ]) {
          const result = (await response.json()) as { error: { reason: string } };
          assert.equal(response.status, 422, JSON.stringify(result));
          assert.equal(result.error.reason, "use_include_in_yard");
        }
      }

      const newMode = await post(requestPath, includeBody({ record_id: closedRecordId }));
      const newModeBody = (await newMode.json()) as { error: { reason: string } };
      assert.equal(newMode.status, 422, JSON.stringify(newModeBody));
      assert.equal(newModeBody.error.reason, "encerrado_comum");
      const inclusionOnClosed = await post(executePath(closedRecordId), includeBody({ record_id: closedRecordId, approval_id: randomUUID() }));
      assert.equal(inclusionOnClosed.status, 422);
      assert.equal(((await inclusionOnClosed.json()) as { error: { reason: string } }).error.reason, "encerrado_comum");
    });
  } finally {
    await close(server);
    approvalModule.resetApprovalRuntimeForTests();
  }
});

async function baseUrlOf(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
