// B-LEG-M14-03P — rotas HTTP da promoção auditada. Prova que o gate exige SIMULTANEAMENTE a chave do
// arquivo (`legacy_archive:read`), a chave da ação (`legacy_archive:promote`), a chave do destino
// (`impound:create`) e a chave da tela (`legacy_archive:read_yard`), que pedido e execução exigem
// o módulo Pátios, que a execução devolve o processo novo com a data efetiva aprovada, e que a resposta
// pública não carrega dado interno nem pessoal (allowlist do §B2 item 8).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { LegacyArchivePromotionService } from "../src/modules/legacy-archive/legacy-archive-promotion.service.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { InMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";
import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import type { ApprovalActorContext } from "../src/modules/work-orders/approval.types.js";
import {
  FakeLegacyArchivePromotionRepository,
  PROMOTION_PLATE,
  PROMOTION_RECORD_ID,
  promotableRecord,
  promotionHttpBody,
} from "./legacy-archive-promotion-test-support.js";
import { FakeLegacyArchiveRepository, memoryApprovalService } from "./legacy-archive-test-support.js";

const ALL_KEYS = "legacy_archive:read,legacy_archive:read_yard,legacy_archive:promote,impound:create";

test("B-LEG-M14-03P R1: gate quádruplo, pedido Pátios, execução idempotente e resposta allowlist", async (t) => {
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

  const read = new FakeLegacyArchiveRepository();
  read.records = [promotableRecord({ tenant_id: tenant.id })];
  const promotion = new FakeLegacyArchivePromotionRepository();
  const approvals = memoryApprovalService();
  const promotionService = new LegacyArchivePromotionService(read, promotion, async () => approvals, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const archiveService = new LegacyArchiveService(read, async () => approvals);

  // O resolvedor só é chamado DENTRO do controller: contar as chamadas é o que distingue "o GATE da
  // rota recusou" de "o serviço recusou". Sem isso, a defesa em profundidade mascara a falta do gate.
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
  try {
    const body = promotionHttpBody();
    const post = (path: string, payload: unknown, headers: Record<string, string> = adminHeaders) =>
      fetch(`${baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(payload) });

    // (a) o gate é quádruplo: tirar QUALQUER uma das quatro chaves fecha a rota.
    for (const permissions of [
      "legacy_archive:read,legacy_archive:read_yard,legacy_archive:promote",
      "legacy_archive:read,legacy_archive:read_yard,impound:create",
      "legacy_archive:read,legacy_archive:promote,impound:create",
      "legacy_archive:read_yard,legacy_archive:promote,impound:create",
    ]) {
      const callsBefore = promotionResolverCalls;
      const response = await post("/api/v1/approvals/legacy-archive-promotions", body, { ...adminHeaders, "x-permissions": permissions });
      assert.equal(response.status, 403, `faltando chave (${permissions}) a rota fecha`);
      assert.equal(promotionResolverCalls, callsBefore, `a chave ausente (${permissions}) é recusada PELO GATE, antes do serviço`);
    }
    // Papel de gestão sem a chave da promoção não promove, mesmo vendo a tela.
    const callsBeforeManager = promotionResolverCalls;
    const manager = await post("/api/v1/approvals/legacy-archive-promotions", body, {
      ...adminHeaders,
      "x-role": "manager",
      "x-permissions": "legacy_archive:read,legacy_archive:read_yard,legacy_archive:export",
    });
    assert.equal(manager.status, 403);
    assert.equal(promotionResolverCalls, callsBeforeManager, "manager é recusado pelo gate, não pelo serviço");

    // (b) tela errada é recusada pelo GATE (403) antes de qualquer validação de corpo; corpo inválido
    //     na tela certa responde o 400 do contrato do arquivo (nunca 500).
    const callsBeforeScreen = promotionResolverCalls;
    const wrongScreen = await post("/api/v1/approvals/legacy-archive-promotions", { ...body, screen: "people" });
    assert.equal(wrongScreen.status, 403, "a promoção só nasce na tela de veículos e pátio");
    assert.equal(promotionResolverCalls, callsBeforeScreen, "a chave da tela é exigida pelo gate");
    const invalid = await post("/api/v1/approvals/legacy-archive-promotions", { ...body, motivo: "   " });
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as { error: { code: string } }).error.code, "LEGACY_ARCHIVE_PROMOTION_INVALID");
    assert.equal(promotionResolverCalls, callsBeforeScreen, "corpo inválido é recusado pelo validador do controller, antes de resolver o serviço");

    await t.test("R6/T-71i: fonte financeira privada recebe a mesma resposta do registro ausente nas duas portas", async (r6) => {
      const privateRecordId = randomUUID();
      const missingRecordId = randomUUID();
      const approvalId = randomUUID();
      read.records.push(promotableRecord({ id: privateRecordId, tenant_id: tenant.id, source_table: "m04fin__patios" }));
      const requestApproval = r6.mock.method(approvals, "request");
      const routes = {
        pedido: (recordId: string, motivo: string) => post(
          "/api/v1/approvals/legacy-archive-promotions", { ...body, record_id: recordId, motivo },
        ),
        execução: (recordId: string, motivo: string) => post(
          `/api/v1/legacy-archive/records/${recordId}/promotions`, { ...body, approval_id: approvalId, motivo },
        ),
      };
      for (const [route, send] of Object.entries(routes)) {
        await r6.test(route, async () => {
          for (const [motivo, status] of [["   ", 400], [body.motivo, 404]] as const) {
            const missing = await send(missingRecordId, motivo);
            const financial = await send(privateRecordId, motivo);
            const expected = await missing.json();
            assert.equal(missing.status, status, JSON.stringify(expected));
            assert.deepEqual(
              { status: financial.status, body: await financial.json() },
              { status, body: expected },
            );
          }
        });
      }
      assert.equal(requestApproval.mock.callCount(), 0);
      assert.deepEqual(promotion.executions, []);
      assert.deepEqual(promotion.outcomes, []);
    });

    // (c) pedido com as quatro chaves → 201; Pátios basta, sem exigir o módulo geral de aprovações.
    const requested = await post("/api/v1/approvals/legacy-archive-promotions", body);
    assert.equal(requested.status, 201);
    const requestedBody = (await requested.json()) as { data: { approval: { id: string; entity_type: string; status: string }; historical_record_id: string } };
    assert.equal(requestedBody.data.approval.entity_type, "legacy_archive_promotion");
    assert.equal(requestedBody.data.approval.status, "pending_approval");
    assert.equal(requestedBody.data.historical_record_id, PROMOTION_RECORD_ID);
    const approvalId = requestedBody.data.approval.id;
    assert.ok(promotionResolverCalls >= 1, "com as quatro chaves o gate abre e o controller resolve o serviço");

    // (d) executar ANTES da decisão → 403 (a aprovação não carrega poder antigo).
    const beforeDecision = await post(`/api/v1/legacy-archive/records/${PROMOTION_RECORD_ID}/promotions`, { ...body, approval_id: approvalId });
    assert.equal(beforeDecision.status, 403, await beforeDecision.text());

    // (e) OUTRO administrador decide pela fila durável.
    const decided = await approvals.approve(
      {
        tenantId: tenant.id,
        userId: approver.id,
        roles: ["tenant_admin"],
        permissions: ["legacy_archive:read", "legacy_archive:read_yard"],
      },
      approvalId,
      { note: "Registro reconhecido como veículo em custódia" },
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

    // (f) execução → 201 com o processo novo e a data efetiva aprovada.
    const executed = await post(`/api/v1/legacy-archive/records/${PROMOTION_RECORD_ID}/promotions`, { ...body, approval_id: approvalId });
    assert.equal(executed.status, 201);
    const executedBody = (await executed.json()) as { data: { process_id: string; historical_record_id: string; effective_from: string; reused: boolean } };
    assert.equal(executedBody.data.historical_record_id, PROMOTION_RECORD_ID);
    assert.equal(executedBody.data.reused, false);
    assert.equal(executedBody.data.effective_from, decided.decidedAt?.toISOString());
    assert.match(executedBody.data.process_id, /^[0-9a-f-]{36}$/);

    // (g) a repetição do MESMO pedido devolve o MESMO processo com 200.
    const replay = await post(`/api/v1/legacy-archive/records/${PROMOTION_RECORD_ID}/promotions`, { ...body, approval_id: approvalId });
    assert.equal(replay.status, 200);
    const replayBody = (await replay.json()) as { data: { process_id: string; reused: boolean } };
    assert.equal(replayBody.data.reused, true);
    assert.equal(replayBody.data.process_id, executedBody.data.process_id);

    // (h) allowlist da resposta pública: nenhum identificador interno, caminho de storage ou dado pessoal.
    for (const serialized of [JSON.stringify(requestedBody), JSON.stringify(executedBody), JSON.stringify(replayBody)]) {
      for (const forbidden of ["tenant_id", "source_key", "content_ref", "storage_key", "base64", "token", "v_placa", PROMOTION_PLATE]) {
        assert.equal(serialized.includes(forbidden), false, `${forbidden} não pode aparecer na resposta`);
      }
    }
    assert.equal(promotion.executions.length, 2, "só as duas execuções chegaram ao repositório");
  } finally {
    await close(server);
    approvalModule.resetApprovalRuntimeForTests();
  }
});

test("B-LEG-M14-03P A02-JWT-sem-patios: pedido e execução exigem Pátios; leitura histórica continua núcleo", async () => {
  const { abrirArnesDoGate } = await import("./helpers/san3-18-gate.js");
  const gate = await abrirArnesDoGate();
  try {
    for (const modules of [[], ["approvals"]] as const) {
      const organization = gate.criarOrganizacao(modules);
      const user = gate.criarUsuario(organization.id, ["tenant_admin"]);
      const token = await gate.token({ tenantId: organization.id, userId: user.id, email: user.email, roles: ["tenant_admin"] });
      for (const path of [
        "/api/v1/approvals/legacy-archive-promotions",
        `/api/v1/legacy-archive/records/${PROMOTION_RECORD_ID}/promotions`,
      ]) {
        const blocked = await gate.chamar("POST", path, { token, body: {} });
        assert.equal(blocked.status, 403, `${path} deve fechar sem Pátios: ${JSON.stringify(blocked.body)}`);
        assert.equal(blocked.reason, "module_not_enabled");
      }
      const historicalRead = await gate.chamar("GET", "/api/v1/legacy-archive/records", { token });
      assert.notEqual(historicalRead.reason, "module_not_enabled", "a leitura do passado continua no núcleo");
    }

    const patiosOrganization = gate.criarOrganizacao(["patios"]);
    const patiosUser = gate.criarUsuario(patiosOrganization.id, ["tenant_admin"]);
    const patiosToken = await gate.token({ tenantId: patiosOrganization.id, userId: patiosUser.id, email: patiosUser.email, roles: ["tenant_admin"] });
    const withoutApprovalsModule = await gate.chamar("POST", "/api/v1/approvals/legacy-archive-promotions", { token: patiosToken, body: {} });
    assert.notEqual(withoutApprovalsModule.reason, "module_not_enabled", "Pátios abre o gate sem contratar o módulo geral de aprovações");
  } finally {
    await gate.fechar();
  }
});

test("B-LEG-M14-03P R2: a fila só revela promoção a leitor autorizado do arquivo e da tela", async () => {
  const repository = new InMemoryApprovalRepository();
  const approvals = new ApprovalService(repository);
  const tenantId = randomUUID();
  const requesterId = randomUUID();
  const promotion = await approvals.request({
    tenantId,
    entityType: "legacy_archive_promotion",
    entityId: "hash-sintetico-da-promocao",
    requestedByUserId: requesterId,
    pendingReason: "Motivo sintético restrito ao arquivo.",
  });
  const common = await approvals.request({
    tenantId,
    entityType: "work_order",
    entityId: randomUUID(),
    requestedByUserId: requesterId,
    pendingReason: "Aprovação operacional sintética.",
  });
  const actor = (permissions: ApprovalActorContext["permissions"], roles: ApprovalActorContext["roles"] = ["manager"]): ApprovalActorContext => ({
    tenantId,
    userId: randomUUID(),
    roles,
    permissions,
  });

  for (const denied of [
    actor(["work_orders:read"]),
    actor(["work_orders:read", "legacy_archive:read"]),
    actor(["work_orders:read", "legacy_archive:read_yard"]),
    actor(["work_orders:read", "legacy_archive:read", "legacy_archive:read_yard"], ["platform_admin"]),
  ]) {
    assert.deepEqual((await approvals.listPending(denied)).map((item) => item.id), [common.id]);
    await assert.rejects(
      approvals.get(denied, promotion.id),
      (error: unknown) => isApprovalNotFound(error),
    );
    await assert.rejects(
      approvals.approve(denied, promotion.id, {}),
      (error: unknown) => isApprovalNotFound(error),
    );
  }

  const authorized = actor(
    ["work_orders:read", "legacy_archive:read", "legacy_archive:read_yard"],
    ["tenant_admin"],
  );
  assert.deepEqual(
    (await approvals.listPending(authorized)).map((item) => item.id).sort(),
    [common.id, promotion.id].sort(),
  );
  assert.equal((await approvals.get(authorized, promotion.id)).id, promotion.id);
});

async function baseUrlOf(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function isApprovalNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    "reason" in error &&
    error.statusCode === 404 &&
    error.reason === "not_found"
  );
}
