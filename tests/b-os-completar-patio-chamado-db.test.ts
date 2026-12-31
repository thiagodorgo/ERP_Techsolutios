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
  const falhar = { chamado: false, aviso: false };
  let falhas = 0;
  let falhasDeAviso = 0;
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
            notification: {
              createManyAndReturn({ args, query }) {
                const rows = Array.isArray(args.data) ? args.data : [args.data];
                if (falhar.aviso && rows.some((row) => row.type === "authority.removal_requested")) {
                  falhasDeAviso += 1;
                  throw new Error("falha sintética no aviso");
                }
                return query(args);
              },
            },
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
    doNorte = await pessoa("legacy_yard_operator", { patios: [norte] });
    doSul = await pessoa("legacy_yard_operator", { patios: [sul] });
    const { ensurePermission } = await import("./helpers/db-permissions.js");
    for (const key of ["authority_removals:receive", "notifications:read", "notifications:update"]) {
      const permission = await ensurePermission(admin, key);
      for (const { userId } of [doNorte, doSul]) {
        await admin.userPermissionGrant.create({
          data: { tenant_id: org, user_id: userId, permission_id: permission.id, effect: "allow",
            reason: "Cenário sintético", created_by: userId, updated_by: userId, starts_at: new Date(0) },
        });
      }
    }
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
    // F13 (credential_unit_not_null): credencial só nasce com unidade da MESMA organização (dado de fixture).
    const unit = await admin.authorityUnit.create({ data: { tenant_id, kind: "ORGAO", name: `Unidade ${randomUUID().slice(0, 8)}` } });
    return (await admin.authorityCredential.create({
      data: { tenant_id, authority_name: "Órgão sintético", username: `org-${randomUUID().slice(0, 8)}`, password_hash: "sintetico", status: "ACTIVE", authority_unit_id: unit.id },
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

  test("T-6 aviso de abertura acompanha o chamado uma vez, inclusive no contador e no detalhe", async () => {
    const os = await novaOs({ yard_id: norte });
    const chamado = await novaChamado(os);
    const { createRemovalTriageNotice, readRemovalTriageAudience } = await import("../src/modules/authority/authority-removal-triage.notice.js");
    const { createDefaultNotificationService } = await import("../src/modules/notifications/notification.service.js");
    const send = createRemovalTriageNotice({ readAudience: readRemovalTriageAudience(h.client), notifications: createDefaultNotificationService });
    const { credential_id, plate } = await admin.authorityRemovalRequest.update({
      where: { id: chamado }, data: { address: "Rua sintética da abertura" },
    });
    await send({ kind: "created", tenantId: org, credentialId: credential_id, callId: chamado,
      plate: plate ?? undefined, address: "Rua sintética da abertura", yardIds: [norte], contentYardId: norte, occurredAt: new Date() });

    const service = await createDefaultNotificationService();
    const actor = ({ userId }: Pessoa) => ({ tenantId: org, userId, permissions: ["notifications:read", "notifications:update"] });
    const recipients = [actor(doNorte), actor(doSul)];
    const list = () => Promise.all(recipients.map((who) => service.listMyNotifications(who)));
    const counts = () => Promise.all(recipients.map((who) => service.countUnread(who)));
    const before = await list();
    assert.deepEqual(before.map((items) => items.length), [1, 0]);
    assert.deepEqual(await counts(), [1, 0]);

    assert.equal((await trocar(empresa, os, sul, norte, "motivo")).status, 200);
    const after = await list();
    assert.deepEqual(after.map((items) => items.length), [0, 1]);
    assert.deepEqual(await counts(), [0, 1]);
    await assert.rejects(service.markAsRead(recipients[0]!, before[0]![0]!.id), { reason: "notification_not_found" });
    assert.match(after[1]![0]!.message, /Órgão sintético.*Rua sintética da abertura/);
    assert.equal(after[1]![0]!.actionUrl, "/patios/pedidos");
    assert.equal((await trocar(empresa, os, sul, norte, "motivo")).status, 409);
    assert.equal((await trocar(empresa, os, sul, sul)).status, 200);
    const rows = await admin.notification.findMany({ where: { tenant_id: org, source_id: chamado, type: "authority.removal_requested" } });
    assert.equal(rows.filter((row) => row.recipient_user_id === doSul.userId).length, 1);
    assert.equal(rows.filter((row) => row.recipient_user_id === empresa.userId).length, 1);
  });

  test("T-7 falha na escrita do aviso desfaz a troca e os avisos da transação", async () => {
    const os = await novaOs({ yard_id: norte });
    const chamado = await novaChamado(os);
    const antes = falhasDeAviso;
    falhar.aviso = true;
    try {
      const { status, body } = await trocar(empresa, os, sul, norte, "motivo");
      assert.deepEqual([status, body.error?.reason], [400, "invalid_request"]);
      assert.equal(falhasDeAviso, antes + 1);
    } finally {
      falhar.aviso = false;
    }
    assert.equal(await patioDaOs(os), norte);
    assert.deepEqual(await patioDoChamado(chamado), { yard_id: norte, status: "OPEN" });
    assert.equal(await admin.notification.count({ where: { tenant_id: org, source_id: chamado } }), 0);
    assert.equal((await eventos(os)).length, 0);
    assert.equal((await auditorias(os)).length, 0);
  });

  test("T-1 chamado aberto muda junto: na fila do pátio novo e fora da do antigo, com ids no rastro", async () => {
    const os = await novaOs({ yard_id: norte });
    const chamado = await novaChamado(os, { yardId: norte, status: "OPEN" });
    const { plate } = await admin.authorityRemovalRequest.findUniqueOrThrow({ where: { id: chamado }, select: { plate: true } });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: org, name: "Diária sintética" } });
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: org, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalog.id },
    });
    const process = await admin.impoundProcess.create({
      data: {
        tenant_id: org, profile_id: profile.id, service_order_id: os, yard_id: norte, origin_authority: "Órgão sintético",
        vehicle_plate: plate, vehicle_model: "Modelo sintético", vehicle_color: "Azul", owner_name: "Titular sintético",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      },
    });
    assert.equal(await naFila(doNorte, chamado), true, "antes: o pátio antigo vê");
    assert.equal(await naFila(doSul, chamado), false, "antes: o pátio novo não vê");

    const r = await trocar(empresa, os, sul, norte, "motivo");
    assert.equal(r.status, 200);

    assert.deepEqual(await patioDoChamado(chamado), { yard_id: sul, status: "OPEN" });
    assert.equal(await patioDaOs(os), sul);
    assert.equal(await naFila(doNorte, chamado), false, "depois: o pátio antigo deixou de ver");
    assert.equal(await naFila(doSul, chamado), true, "depois: o pátio novo vê");
    assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: process.id } })).yard_id, norte);
    for (const suffix of ["", "/handoff", "/options"]) {
      const route = `/authority-removals/${chamado}${suffix}`;
      assert.equal((await chamar(doNorte, "GET", route)).status, 404, route);
      assert.equal((await chamar(doSul, "GET", route)).status, 200, route);
    }
    assert.equal((await chamar(doNorte, "POST", `/authority-removals/${chamado}/receive`)).status, 404);

    const [evento] = await eventos(os);
    assert.deepEqual(evento!.metadata, {
      fromYardId: norte,
      toYardId: sul,
      reason: "motivo",
      removalCallIds: [chamado],
      removalCallYardChanges: [{ id: chamado, fromYardId: norte, toYardId: sul }],
    });
    const [auditoria] = await auditorias(os);
    const metadata = JSON.stringify(auditoria!.metadata);
    assert.ok(metadata.includes(chamado), "a auditoria leva o id nosso do chamado");
    assert.deepEqual((auditoria!.metadata as { removalCallYardChanges?: unknown }).removalCallYardChanges,
      [{ id: chamado, fromYardId: norte, toYardId: sul }]);
    assert.ok(!metadata.includes("motivo"), "a auditoria não leva o texto do motivo");
  });

  test("T-1b completar o pátio de OS antiga leva o chamado junto", async () => {
    const os = await novaOs({ yard_id: null });
    const chamado = await novaChamado(os, { yardId: norte, status: "OPEN" });
    const r = await trocar(empresa, os, sul, null);
    assert.equal(r.status, 200);
    assert.deepEqual(await patioDoChamado(chamado), { yard_id: sul, status: "OPEN" });
    assert.equal(await naFila(doSul, chamado), true);
    const [evento] = await eventos(os);
    assert.deepEqual(evento!.metadata, {
      fromYardId: null,
      toYardId: sul,
      removalCallIds: [chamado],
      removalCallYardChanges: [{ id: chamado, fromYardId: norte, toYardId: sul }],
    });
  });

  test("T-2 encerrado não muda; RECEIVED muda (está no ciclo da fila)", async () => {
    for (const encerrado of ["DISPATCHED", "CANCELLED"] as const) {
      const os = await novaOs({ yard_id: norte });
      const chamado = await novaChamado(os, { yardId: norte, status: encerrado });
      assert.equal((await trocar(empresa, os, sul, norte, "motivo")).status, 200);
      assert.deepEqual(await patioDoChamado(chamado), { yard_id: norte, status: encerrado }, encerrado);
      assert.equal(await admin.notification.count({ where: { tenant_id: org, source_id: chamado } }), 0, encerrado);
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

  test("T-4b OS sem chamado troca de pátio com a trilha habitual", async () => {
    const os = await novaOs({ yard_id: norte });
    assert.equal((await trocar(empresa, os, sul, norte, "motivo")).status, 200);
    assert.equal(await patioDaOs(os), sul);
    const [evento] = await eventos(os);
    assert.deepEqual(evento!.metadata, { fromYardId: norte, toYardId: sul, reason: "motivo" });
  });

  test("T-5 trocar e atender o chamado ao mesmo tempo: sem impasse, estado final coerente (10 voltas com barreira)", { timeout: 180_000 }, async () => {
    const service = new AuthorityRemovalQueueService(h.client);
    for (let volta = 0; volta < 10; volta += 1) {
      const os = await novaOs({ yard_id: norte });
      const chamado = await novaChamado(os, { yardId: norte, status: "OPEN" });
      const [{ updated_at: versao }] = await admin.$queryRawUnsafe<[{ updated_at: Date }]>(
        "SELECT updated_at FROM authority_removal_requests WHERE tenant_id=$1::uuid AND id=$2::uuid", org, chamado,
      );

      const emVoo: Array<Promise<unknown>> = [];
      await admin.$transaction(
        async (tx) => {
          const esperar = async () => {
            for (let i = 0; ; i += 1) {
              const [{ total }] = await admin.$queryRawUnsafe<[{ total: number }]>(
                `SELECT count(*)::int AS total FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'`,
                h.role.roleName,
              );
              if (total >= emVoo.length) break;
              assert.ok(i < 150, `volta ${volta}: ${emVoo.length} pedidos deveriam estar esperando (há ${total})`);
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          };
          await tx.$queryRawUnsafe("SELECT id FROM authority_removal_requests WHERE id = $1::uuid FOR UPDATE", chamado);
          // O aceite exige a versão vista: entra primeiro na espera, porque a troca muda a versão do chamado.
          emVoo.push(service.receive({ tenantId: org, userId: empresa.userId }, chamado, versao));
          await esperar();
          emVoo.push(trocar(empresa, os, sul, norte, "motivo"));
          await esperar();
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