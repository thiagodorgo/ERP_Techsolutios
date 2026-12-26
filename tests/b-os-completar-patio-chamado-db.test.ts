import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { novaPessoa, type Alcance, type Pessoa } from "./helpers/work-order-yard.js";

// F3 (chamado) — ao trocar (ou completar) o pátio da OS, o chamado aberto do órgão ligado àquela OS, da mesma
// organização, vai junto na MESMA transação. Encerrado não muda; falha na gravação do chamado desfaz a troca inteira.
// Sessão real, alcance gravado, papel sem superusuário e sem bypass de RLS.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("F3 (chamado) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  // Falha forçada DENTRO da transação do produto: falha na gravação do chamado desfaz a troca inteira (T-3).
  const falhar = { chamado: false };
  let falhas = 0;
  let h: SessaoRealHarness;
  let admin: PrismaClient;
  let AuthorityRemovalQueueService: typeof import("../src/modules/authority/authority-removal-queue.service.js").AuthorityRemovalQueueService;
  let org = "";
  let outraOrg = "";
  let filial = "";
  let norte = "";
  let sul = "";
  let deFora = "";
  let empresa: Pessoa;
  let doNorte: Pessoa;
  let doSul: Pessoa;

  const patio = async (tenant_id: string, branch_id: string, name: string, active = true) =>
    (await admin.yard.create({ data: { tenant_id, branch_id, name, address: "Rua Sintética", active } })).id;

  before(async () => {
    h = await montarSessaoReal(connectionString, {
      embrulharCliente: (client) =>
        client.$extends({
          query: {
            authorityRemovalRequest: {
              updateMany({ args, query }) {
                if (falhar.chamado && ((args.where as { work_order_id?: unknown } | undefined)?.work_order_id ?? undefined) !== undefined) {
                  falhas += 1;
                  throw new Error("falha sintética no chamado");
                }
                return query(args);
              },
            },
          },
        }) as unknown as PrismaClient,
    });
    ({ AuthorityRemovalQueueService } = await import("../src/modules/authority/authority-removal-queue.service.js"));
    admin = h.admin;
    org = (await novaOrganizacao(h, "os-chamado-1")).tenantId;
    outraOrg = (await novaOrganizacao(h, "os-chamado-2")).tenantId;
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    filial = await insertFilialSql(admin, org);
    norte = await patio(org, filial, "Norte");
    sul = await patio(org, filial, "Sul");
    deFora = await patio(outraOrg, await insertFilialSql(admin, outraOrg), "De fora");
    const pessoa = (papel: string, alcance: Alcance) => novaPessoa(h, org, papel, alcance);
    empresa = await pessoa("tenant_admin", "empresa");
    doNorte = await pessoa("operator", { patios: [norte] });
    doSul = await pessoa("operator", { patios: [sul] });
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  const chamar = (quem: Pessoa, method: string, caminho: string, body?: Record<string, unknown>) =>
    requestJson(h.baseUrl, `/api/v1${caminho}`, { method, headers: quem.headers, ...(body ? { body } : {}) });
  const trocar = (quem: Pessoa, id: string, yard_id: string, expected_yard_id: string | null, reason?: string) =>
    chamar(quem, "PATCH", `/work-orders/${id}/yard`, { yard_id, expected_yard_id, ...(reason === undefined ? {} : { reason }) });

  async function novaOs(over: { yard_id?: string | null; tenant_id?: string; status?: string } = {}): Promise<string> {
    const { id } = await admin.workOrder.create({
      data: { tenant_id: over.tenant_id ?? org, code: `F3C-${randomUUID().slice(0, 12)}`, title: "OS sintética", ...over } as never,
      select: { id: true },
    });
    return id;
  }
  const patioDaOs = async (id: string) => (await admin.workOrder.findUniqueOrThrow({ where: { id } })).yard_id;
  const patioDoChamado = async (id: string) =>
    (await admin.authorityRemovalRequest.findUniqueOrThrow({ where: { id }, select: { yard_id: true, status: true } }));
  const eventos = (id: string) =>
    admin.workOrderEvent.findMany({ where: { work_order_id: id, event_type: "work_order_yard_changed" } });
  const auditorias = (id: string) =>
    admin.auditLog.findMany({ where: { tenant_id: org, action: "work_order.yard_changed", entity_id: id } });

  async function credencial(tenant_id: string): Promise<string> {
    return (await admin.authorityCredential.create({
      data: { tenant_id, authority_name: "Órgão sintético", username: `org-${randomUUID().slice(0, 8)}`, password_hash: "sintetico", status: "ACTIVE" },
      select: { id: true },
    })).id;
  }

  async function novaChamado(osId: string, over: { yardId?: string | null; status?: string; tenantId?: string } = {}): Promise<string> {
    const tenantId = over.tenantId ?? org;
    return (await admin.authorityRemovalRequest.create({
      data: {
        tenant_id: tenantId,
        credential_id: await credencial(tenantId),
        work_order_id: osId,
        plate: randomUUID().replace(/\W/g, "").slice(0, 7).toUpperCase(),
        status: over.status ?? "OPEN",
        ...(over.status === "RECEIVED" ? { received_at: new Date(), received_by: empresa.userId } : {}),
        yard_id: over.yardId === undefined ? norte : over.yardId,
      },
      select: { id: true },
    })).id;
  }

  const fila = (quem: Pessoa, status = "OPEN") =>
    new AuthorityRemovalQueueService(h.client).list({ tenantId: org, userId: quem.userId }, { status, limit: 50, offset: 0 });
  const naFila = async (quem: Pessoa, chamadoId: string, status = "OPEN") =>
    (await fila(quem, status)).items.some((item) => item.id === chamadoId);

  test("T-1 chamado aberto muda junto: na fila do pátio novo e fora da do antigo, com ids no rastro", async () => {
    const os = await novaOs({ yard_id: norte });
    const chamado = await novaChamado(os, { yardId: norte, status: "OPEN" });
    assert.equal(await naFila(doNorte, chamado), true, "antes: o pátio antigo vê");
    assert.equal(await naFila(doSul, chamado), false, "antes: o pátio novo não vê");

    const r = await trocar(empresa, os, sul, norte, "motivo");
    assert.equal(r.status, 200);

    assert.deepEqual(await patioDoChamado(chamado), { yard_id: sul, status: "OPEN" });
    assert.equal(await patioDaOs(os), sul);
    assert.equal(await naFila(doNorte, chamado), false, "depois: o pátio antigo deixou de ver");
    assert.equal(await naFila(doSul, chamado), true, "depois: o pátio novo vê");

    const [evento] = await eventos(os);
    assert.deepEqual(evento!.metadata, { fromYardId: norte, toYardId: sul, reason: "motivo", removalCallIds: [chamado] });
    const [auditoria] = await auditorias(os);
    const metadata = JSON.stringify(auditoria!.metadata);
    assert.ok(metadata.includes(chamado), "a auditoria leva o id nosso do chamado");
    assert.ok(metadata.includes(norte) && metadata.includes(sul));
    assert.ok(!metadata.includes("motivo"), "a auditoria não leva o texto do motivo");
  });

  test("T-1b completar o pátio de OS antiga leva o chamado junto", async () => {
    const os = await novaOs({ yard_id: null });
    const chamado = await novaChamado(os, { yardId: norte, status: "OPEN" });
    const r = await trocar(empresa, os, sul, null);
    assert.equal(r.status, 200);
    assert.deepEqual(await patioDoChamado(chamado), { yard_id: sul, status: "OPEN" });
    assert.equal(await naFila(doSul, chamado), true);
  });

  test("T-2 encerrado não muda; RECEIVED muda (está no ciclo da fila)", async () => {
    for (const encerrado of ["DISPATCHED", "CANCELLED"] as const) {
      const os = await novaOs({ yard_id: norte });
      const chamado = await novaChamado(os, { yardId: norte, status: encerrado });
      assert.equal((await trocar(empresa, os, sul, norte, "motivo")).status, 200);
      assert.deepEqual(await patioDoChamado(chamado), { yard_id: norte, status: encerrado }, encerrado);
    }
    const os = await novaOs({ yard_id: norte });
    const recebido = await novaChamado(os, { yardId: norte, status: "RECEIVED" });
    assert.equal((await trocar(empresa, os, sul, norte, "motivo")).status, 200);
    assert.deepEqual(await patioDoChamado(recebido), { yard_id: sul, status: "RECEIVED" }, "RECEIVED vai junto");
  });

  test("T-3 falha na gravação do chamado desfaz a troca inteira", async () => {
    const os = await novaOs({ yard_id: norte });
    const chamado = await novaChamado(os, { yardId: norte, status: "OPEN" });
    falhar.chamado = true;
    try {
      const antes = falhas;
      const { status } = await trocar(empresa, os, sul, norte, "motivo");
      assert.ok(status >= 400, `a falha injetada devolve erro: ${status}`);
      assert.equal(falhas, antes + 1, "a falha foi injetada");
    } finally {
      falhar.chamado = false;
    }
    assert.equal(await patioDaOs(os), norte, "OS pátio intacto");
    assert.deepEqual(await patioDoChamado(chamado), { yard_id: norte, status: "OPEN" }, "chamado intacto");
    assert.equal((await eventos(os)).length, 0, "sem evento");
    assert.equal((await auditorias(os)).length, 0, "sem auditoria");
  });

  test("T-4 chamado de outra organização intacto", async () => {
    const osOutra = await novaOs({ tenant_id: outraOrg, yard_id: deFora });
    const chamadoOutra = await novaChamado(osOutra, { tenantId: outraOrg, yardId: deFora, status: "OPEN" });

    const os = await novaOs({ yard_id: norte });
    await novaChamado(os, { yardId: norte, status: "OPEN" });
    assert.equal((await trocar(empresa, os, sul, norte, "motivo")).status, 200);

    assert.deepEqual(await patioDoChamado(chamadoOutra), { yard_id: deFora, status: "OPEN" }, "chamado de outra organização intacto");
  });

  test("T-5 trocar e atender o chamado ao mesmo tempo: sem impasse, estado final coerente (10 voltas com barreira)", { timeout: 180_000 }, async () => {
    const service = new AuthorityRemovalQueueService(h.client);
    for (let volta = 0; volta < 10; volta += 1) {
      const os = await novaOs({ yard_id: norte });
      const chamado = await novaChamado(os, { yardId: norte, status: "OPEN" });

      const emVoo: Array<Promise<unknown>> = [];
      await admin.$transaction(
        async (tx) => {
          await tx.$queryRawUnsafe("SELECT id FROM authority_removal_requests WHERE id = $1::uuid FOR UPDATE", chamado);
          emVoo.push(service.receive({ tenantId: org, userId: empresa.userId }, chamado));
          emVoo.push(trocar(empresa, os, sul, norte, "motivo"));
          for (let i = 0; ; i += 1) {
            const [{ total }] = await admin.$queryRawUnsafe<[{ total: number }]>(
              `SELECT count(*)::int AS total FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'`,
              h.role.roleName,
            );
            if (total >= emVoo.length) break;
            assert.ok(i < 150, `volta ${volta}: ${emVoo.length} pedidos deveriam estar esperando (há ${total})`);
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          // Quem troca tem de esperar o chamado antes de travar a OS. A ordem inversa torna este NOWAIT vermelho.
          await tx.$queryRawUnsafe("SELECT id FROM work_orders WHERE id = $1::uuid FOR UPDATE NOWAIT", os);
        },
        { timeout: 10_000 },
      );
      const [recebido, trocado] = await Promise.all(emVoo);
      assert.equal((trocado as { status: number }).status, 200, `volta ${volta}: a troca conclui`);
      assert.equal((recebido as { status: string }).status, "RECEIVED", `volta ${volta}: o atendimento conclui`);

      const [chamadoFinal] = await admin.$queryRawUnsafe<Array<{ status: string; yard_id: string | null; received_by: string | null }>>(
        "SELECT status, yard_id::text, received_by::text FROM authority_removal_requests WHERE tenant_id=$1::uuid AND id=$2::uuid",
        org,
        chamado,
      );
      assert.deepEqual(chamadoFinal, { status: "RECEIVED", yard_id: sul, received_by: empresa.userId }, `volta ${volta}: estado final coerente`);
      assert.equal((await eventos(os)).length, 1, `volta ${volta}: um evento de troca`);
      const [evento] = await eventos(os);
      assert.deepEqual((evento!.metadata as { removalCallIds?: string[] }).removalCallIds, [chamado], `volta ${volta}: o evento diz que o chamado mudou junto`);
      const [recebidoAudit] = await admin.$queryRawUnsafe<Array<{ audits: number }>>(
        "SELECT count(*)::int AS audits FROM audit_logs WHERE tenant_id=$1::uuid AND entity_id=$2::text AND action='authority_removal.received'",
        org,
        chamado,
      );
      assert.equal(recebidoAudit!.audits, 1, `volta ${volta}: uma auditoria de recebimento`);
    }
  });
}