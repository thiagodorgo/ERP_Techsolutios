import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { concederEmpresaInteira } from "./helpers/whole-company-access.js";

// B-LEG-M10-03 — o braço DURÁVEL da pré-entrada (V-R5-07, §4.2/§4.4): a unidade atômica `runTowIntakeCompletionUnit`
// (uma ÚNICA transação com trava `FOR UPDATE` + recibo durável `tow_intake_action_receipts`), exercida PELA ROTA do
// sync mobile contra o PostgreSQL de verdade, com papel efêmero NOSUPERUSER NOBYPASSRLS sob RLS. T-03A-DB02 (replay
// durável via recibo do banco), T-03A-DB03 (dois reenvios simultâneos: 1 aceito + 1 already_applied), T-03A-DB04
// (falha injetada na fila de Aprovações: a unidade volta INTEIRA — nada gravado) e T-03A-DB08 (RLS ENABLE+FORCE,
// isolamento entre organizações e trigger append-only).

const ROTA = "/api/v1/mobile/sync/work-order-actions";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M10-03 T-03A-DB02/03/04/08 exigem DATABASE_URL", { skip: "PostgreSQL indisponível." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = "teste-b-leg-m10-03-sync";
  process.env.JWT_EXPIRES_IN = "15m";

  let h: SessaoRealHarness | undefined;

  async function harness(): Promise<SessaoRealHarness> {
    if (h) return h;
    h = await montarSessaoReal(connectionString!);
    assert.equal(process.env.CORE_SAAS_PERSISTENCE, "prisma", "a persistência do arnês é Prisma");
    return h;
  }

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  // Um operador (tenant_wide na mutação de OS) com as DUAS chaves do canhão de guincho + a permissão de status
  // exigida pelo sync (`assertSyncActor`). O papel nasce vazio — as chaves são grants EXPLÍCITOS, como o runbook.
  async function operador(h: SessaoRealHarness, tag: string) {
    const org = await novaOrganizacao(h, tag, { roleKey: "operator" });
    await concederEmpresaInteira(h.admin, org.tenantId, org.userId);
    await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    for (const key of ["work_orders:status", "mobile:tow:access", "mobile:tow:intake"]) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
    }
    const sessao = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });
    return { tenantId: org.tenantId, userId: org.userId, token: sessao.accessToken, sessionId: sessao.sessionId };
  }

  // OS semeada DIRETO em `in_progress` — o único antecessor vivo de `completed` — sem vistoria de entrega em aberto.
  async function criarOsInProgress(h: SessaoRealHarness, tenantId: string, tag: string): Promise<string> {
    const sufixo = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const code = `os-${tag}-${sufixo}`;
    const rows = await h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO work_orders (tenant_id, code, title, status)
      VALUES (${tenantId}::uuid, ${code}, ${"OS " + tag}, 'in_progress')
      RETURNING id::text AS id
    `;
    return rows[0].id;
  }

  // O MESMO corpo dos testes de memória (chaves já aprovadas pela allowlist estrita e sem validação de formato).
  function intakePayload(workOrderId: string): Record<string, unknown> {
    return {
      work_order_id: workOrderId,
      version: "tow_intake_v1",
      drv_number: "DRV-1024",
      vehicle: { plate: "BRA2E19", brand: "Scania", model: "P360", color: "branco" },
      driver: { name: "Guincheiro Teste", document: "11122233344", phone: "11999998888" },
      owner: { name: "Proprietário Teste", document: "55566677788", phone: "11977776666" },
      call: { origin: "Rodovia A", destination: "Pátio Central" },
    };
  }

  function towIntakeAction(workOrderId: string, clientActionId: string) {
    return { client_action_id: clientActionId, type: "work_order.tow_complete_with_intake", payload: intakePayload(workOrderId) };
  }

  async function chamar(h: SessaoRealHarness, token: string, actions: unknown[]) {
    return requestJson(h.baseUrl, ROTA, {
      method: "POST",
      headers: portador(token),
      body: { client_batch_id: randomUUID(), actions },
    });
  }

  async function contarRecibos(h: SessaoRealHarness, tenantId: string): Promise<number> {
    const rows = await h.admin.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM tow_intake_action_receipts WHERE tenant_id = ${tenantId}::uuid
    `;
    return rows[0].n;
  }

  async function contarEventosConcluidos(h: SessaoRealHarness, tenantId: string, osId: string): Promise<number> {
    const rows = await h.admin.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM work_order_events
       WHERE tenant_id = ${tenantId}::uuid AND work_order_id = ${osId}::uuid AND event_type = 'work_order_completed'
    `;
    return rows[0].n;
  }

  async function contarAprovacoes(h: SessaoRealHarness, tenantId: string, osId: string): Promise<number> {
    const rows = await h.admin.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM operational_approvals
       WHERE tenant_id = ${tenantId}::uuid AND work_order_id = ${osId}::uuid
    `;
    return rows[0].n;
  }

  type LinhaOs = {
    status: string;
    service_details: Record<string, unknown> | null;
    completed_at: Date | null;
  };

  async function lerOs(h: SessaoRealHarness, tenantId: string, osId: string): Promise<LinhaOs> {
    const rows = await h.admin.$queryRaw<Array<LinhaOs>>`
      SELECT status, service_details, completed_at FROM work_orders
       WHERE tenant_id = ${tenantId}::uuid AND id = ${osId}::uuid
    `;
    return rows[0];
  }

  // A fila work_order.status_change e a rota de status concluem a OS pelo mesmo serviço. Não confundir com
  // field_dispatch.status_change: a prova da etapa do despacho é separada.
  test("T-29: REST e ação offline de status da OS convergem na derivação de km", async () => {
    const h = await harness();
    const { tenantId, token } = await operador(h, "km-convergencia");
    const viaRest = await criarOsInProgress(h, tenantId, "km-rest");
    const viaOffline = await criarOsInProgress(h, tenantId, "km-offline");
    for (const id of [viaRest, viaOffline]) {
      await h.admin.workOrder.update({ where: { id }, data: { removal_requested_at: new Date(), mileage_start: 10, mileage_end: 52 } });
    }
    const rest = await requestJson(h.baseUrl, `/api/v1/work-orders/${viaRest}/status`, {
      method: "PATCH", headers: portador(token), body: { status: "completed" },
    });
    assert.equal(rest.status, 200, JSON.stringify(rest.body));
    const sync = await chamar(h, token, [{
      client_action_id: randomUUID(), type: "work_order.status_change",
      payload: { work_order_id: viaOffline, status: "completed" },
    }]);
    assert.equal(sync.status, 200, JSON.stringify(sync.body));
    assert.equal(sync.body.data.summary.accepted, 1, JSON.stringify(sync.body));
    for (const id of [viaRest, viaOffline]) {
      const os = await h.admin.workOrder.findUniqueOrThrow({ where: { id } });
      assert.equal(os.status, "completed");
      assert.equal(os.tow_km_to_delivery?.toString(), "42");
    }
  });

  test("B-LEG-M10-03 T-03A-DB02: aceito grava tudo; replay duravel nao duplica", async () => {
    const h = await harness();
    const { tenantId, token } = await operador(h, "db02");
    const osId = await criarOsInProgress(h, tenantId, "db02");
    const actionId = randomUUID();
    const acao = towIntakeAction(osId, actionId);

    const primeira = await chamar(h, token, [acao]);
    assert.equal(primeira.status, 200, `primeira ${JSON.stringify(primeira.body).slice(0, 300)}`);
    assert.equal(primeira.body.data.summary.accepted, 1);
    assert.equal(primeira.body.data.summary.rejected, 0);
    assert.equal(primeira.body.data.accepted[0].status, "accepted");
    assert.equal(primeira.body.data.accepted[0].work_order_id, osId);

    const concluida = await lerOs(h, tenantId, osId);
    assert.equal(concluida.status, "completed");
    assert.ok(concluida.completed_at instanceof Date, "completed_at é gravado");
    const stored = concluida.service_details?.tow_intake_v1 as
      | { readonly source: string; readonly client_action_id: string; readonly drv_number: string } | undefined;
    assert.ok(stored, "serviceDetails.tow_intake_v1 existe");
    assert.equal(stored.source, "mobile_sync");
    assert.equal(stored.client_action_id, actionId);
    assert.equal(stored.drv_number, "DRV-1024");

    assert.equal(await contarRecibos(h, tenantId), 1, "o recibo durável nasceu na mesma unidade");
    assert.equal(await contarEventosConcluidos(h, tenantId, osId), 1, "um evento work_order_completed");
    assert.equal(await contarAprovacoes(h, tenantId, osId), 1, "um pedido de aprovação");

    // Limpa o recibo EM MEMÓRIA do harness de sync: o reenvio idêntico percorre o fast-path DURÁVEL (recibo no banco).
    const { resetMobileWorkOrderSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-work-order-sync.js");
    resetMobileWorkOrderSyncRuntimeForTests();

    const replay = await chamar(h, token, [acao]);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.summary.accepted, 0);
    assert.equal(replay.body.data.summary.already_applied, 1);
    assert.equal(replay.body.data.already_applied[0].work_order_id, osId);

    assert.equal(await contarRecibos(h, tenantId), 1, "o replay não grava segundo recibo");
    assert.equal(await contarEventosConcluidos(h, tenantId, osId), 1, "o replay não grava segundo evento");
    assert.equal(await contarAprovacoes(h, tenantId, osId), 1, "o replay não cria segundo pedido");
  });

  test("B-LEG-M10-03 T-03A-DB03: reenvios simultaneos ficam 1 aceito + 1 already_applied", async () => {
    const h = await harness();
    const { tenantId, token } = await operador(h, "db03");
    const osId = await criarOsInProgress(h, tenantId, "db03");
    const acao = towIntakeAction(osId, randomUUID());

    const { resetMobileWorkOrderSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-work-order-sync.js");
    resetMobileWorkOrderSyncRuntimeForTests();

    const [esquerda, direita] = await Promise.all([chamar(h, token, [acao]), chamar(h, token, [acao])]);
    assert.equal(esquerda.status, 200);
    assert.equal(direita.status, 200);
    const aceitas = esquerda.body.data.summary.accepted + direita.body.data.summary.accepted;
    const jaAplicadas = esquerda.body.data.summary.already_applied + direita.body.data.summary.already_applied;
    assert.equal(aceitas, 1, "exatamente um dos reenvios aceito");
    assert.equal(jaAplicadas, 1, "o outro é already_applied — o FOR UPDATE serializou a unidade");

    assert.equal(await contarRecibos(h, tenantId), 1, "um único recibo nos dois reenvios");
    assert.equal(await contarEventosConcluidos(h, tenantId, osId), 1);
    assert.equal(await contarAprovacoes(h, tenantId, osId), 1);
    assert.equal((await lerOs(h, tenantId, osId)).status, "completed");
  });

  test("B-LEG-M10-03 T-03A-DB04: falha na fila de aprovacoes volta a unidade inteira", async () => {
    const h = await harness();
    const { tenantId, token } = await operador(h, "db04");
    const osId = await criarOsInProgress(h, tenantId, "db04");
    const acao = towIntakeAction(osId, randomUUID());

    const { PrismaApprovalRepository } = await import("../src/modules/work-orders/approval-prisma.repository.js");
    const original = PrismaApprovalRepository.prototype.request;
    PrismaApprovalRepository.prototype.request = async () => {
      throw new Error("B-LEG-M10-03 DB04: falha injetada no pedido de aprovação");
    };

    try {
      const falha = await chamar(h, token, [acao]);
      assert.equal(falha.status, 200, "o lote devolve 200 com a ação recusada por item");
      assert.equal(falha.body.data.summary.accepted, 0);
      assert.equal(falha.body.data.summary.rejected, 1);
      const item = falha.body.data.rejected[0];
      assert.equal(item.status, "rejected");
      assert.equal(item.error.code, "BAD_REQUEST");
      assert.equal(item.error.reason, "invalid_action");

      // A unidade é UMA transação: a falha da fila de Aprovações (dentro dela) derruba a conclusão INTEIRA.
      const os = await lerOs(h, tenantId, osId);
      assert.equal(os.status, "in_progress", "a OS não foi concluída");
      assert.equal(os.completed_at, null, "completed_at não foi gravado");
      assert.equal(os.service_details?.tow_intake_v1, undefined, "serviceDetails.tow_intake_v1 não foi gravado");
      assert.equal(await contarRecibos(h, tenantId), 0, "nenhum recibo");
      assert.equal(await contarEventosConcluidos(h, tenantId, osId), 0, "nenhum evento");
      assert.equal(await contarAprovacoes(h, tenantId, osId), 0, "nenhum pedido");
    } finally {
      PrismaApprovalRepository.prototype.request = original;
    }

    // Reenvio depois do restauro: aceito por completo, e tudo nasce uma única vez.
    const refeito = await chamar(h, token, [acao]);
    assert.equal(refeito.status, 200);
    assert.equal(refeito.body.data.summary.accepted, 1);
    assert.equal(await contarRecibos(h, tenantId), 1);
    assert.equal(await contarEventosConcluidos(h, tenantId, osId), 1);
    assert.equal(await contarAprovacoes(h, tenantId, osId), 1);
    assert.equal((await lerOs(h, tenantId, osId)).status, "completed");
  });

  test("B-LEG-M10-03 T-03A-DB08: RLS ENABLE+FORCE isola organizacoes e o trigger e append-only", async () => {
    const h = await harness();

    // O papel efêmero do arnês é exatamente o perfil de produção: sem SUPERUSER e sem BYPASSRLS.
    const identidade = await h.client.$queryRaw<Array<{ nome: string }>>`SELECT current_user AS nome`;
    const papel = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${identidade[0].nome}
    `;
    assert.deepEqual(
      { rolsuper: papel[0].rolsuper, rolbypassrls: papel[0].rolbypassrls },
      { rolsuper: false, rolbypassrls: false },
      "o papel efêmero não supera RLS",
    );

    // RLS ENABLE + FORCE e a política por organização nos metadados do catálogo.
    const flag = await h.client.$queryRaw<Array<{ rls: boolean; force: boolean }>>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE relname = 'tow_intake_action_receipts'
    `;
    assert.deepEqual({ rls: flag[0].rls, force: flag[0].force }, { rls: true, force: true }, "RLS ENABLE + FORCE");
    const politicas = await h.client.$queryRaw<Array<{ qual: string; with_check: string }>>`
      SELECT qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'tow_intake_action_receipts' AND policyname = 'tow_intake_action_receipts_tenant_isolation'
    `;
    assert.equal(politicas.length, 1, "a política por organização existe");
    assert.match(politicas[0].qual, /app\.current_tenant_id/, "USING usa o contexto de organização");
    assert.match(politicas[0].with_check, /app\.current_tenant_id/, "WITH CHECK usa o contexto de organização");

    // Três organizações, um recibo em cada uma (gravado sob o GUC da própria organização, com o papel efêmero).
    const { withTenantRls } = await import("../src/database/rls.js");
    const hash64 = "c".repeat(64);
    const organizacoes = [] as Array<{ tenantId: string; userId: string; chave: string }>;
    for (const [rotulo, chave] of [["a-db08", "db08-a"], ["b-db08", "db08-b"], ["c-db08", "db08-c"]] as const) {
      const org = await novaOrganizacao(h, rotulo);
      await withTenantRls(h.client, org.tenantId, (tx) =>
        tx.towIntakeActionReceipt.create({
          data: { tenant_id: org.tenantId, actor_user_id: org.userId, client_action_id: chave, payload_hash: hash64, source: "mobile_sync" },
        }),
      );
      organizacoes.push({ tenantId: org.tenantId, userId: org.userId, chave });
    }

    // Sem GUC de organização, a política casa `tenant_id` com NULL e o papel efêmero enxerga ZERO linhas.
    const semContexto = await h.client.towIntakeActionReceipt.findMany();
    assert.equal(semContexto.length, 0, "sem GUC de organização a tabela devolve zero linhas");

    // Sob o GUC de A, enxerga SÓ o recibo de A.
    const contextoA = await withTenantRls(h.client, organizacoes[0].tenantId, (tx) => tx.towIntakeActionReceipt.findMany());
    assert.deepEqual(
      contextoA.map((linha) => linha.client_action_id).sort(),
      ["db08-a"],
      "sob o GUC de A só o recibo de A é visível",
    );

    // Ler o recibo de B sob o GUC de A devolve zero (a política esconde a linha alheia).
    const reciboB = await withTenantRls(h.client, organizacoes[0].tenantId, (tx) =>
      tx.towIntakeActionReceipt.findUnique({
        where: {
          tenant_id_actor_user_id_client_action_id: {
            tenant_id: organizacoes[1].tenantId,
            actor_user_id: organizacoes[1].userId,
            client_action_id: "db08-b",
          },
        },
      }),
    );
    assert.equal(reciboB, null, "a linha de B é invisível sob o contexto de A");

    // Gravar recibo de B sob o GUC de A viola o WITH CHECK — a faísca errada não entra.
    function textoDoErro(error: unknown): string {
      const err = error as { code?: string; message?: string; meta?: { message?: string } };
      return [err?.code, err?.message, err?.meta?.message].filter(Boolean).join(" ");
    }
    await assert.rejects(
      withTenantRls(h.client, organizacoes[0].tenantId, (tx) =>
        tx.towIntakeActionReceipt.create({
          data: { tenant_id: organizacoes[2].tenantId, actor_user_id: organizacoes[2].userId, client_action_id: "db08-invasao", payload_hash: hash64, source: "mobile_sync" },
        }),
      ),
      (error: unknown) => /row-level security|row level security/i.test(textoDoErro(error)),
      "escrita em outra organização sob o GUC de A é recusada pela política",
    );

    // O trigger append-only derruba UPDATE e DELETE mesmo sob o contexto de organização correto.
    const a = organizacoes[0];
    await assert.rejects(
      withTenantRls(h.client, a.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE "tow_intake_action_receipts" SET "source" = 'mobile_sync' WHERE "client_action_id" = $1`,
          a.chave,
        ),
      ),
      (error: unknown) => /append-only/i.test(textoDoErro(error)),
      "UPDATE é recusado pelo trigger append-only",
    );
    await assert.rejects(
      withTenantRls(h.client, a.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `DELETE FROM "tow_intake_action_receipts" WHERE "client_action_id" = $1`,
          a.chave,
        ),
      ),
      (error: unknown) => /append-only/i.test(textoDoErro(error)),
      "DELETE é recusado pelo trigger append-only",
    );

    // O recibo de A segue íntegro depois das tentativas de mutação.
    const apos = await withTenantRls(h.client, a.tenantId, (tx) =>
      tx.towIntakeActionReceipt.findUnique({
        where: { tenant_id_actor_user_id_client_action_id: { tenant_id: a.tenantId, actor_user_id: a.userId, client_action_id: a.chave } },
      }),
    );
    assert.ok(apos, "o recibo de A continua presente");
  });
}