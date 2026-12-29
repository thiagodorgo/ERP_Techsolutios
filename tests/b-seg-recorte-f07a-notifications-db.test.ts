import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-SEG-RECORTE-PATIO F07a — recorte de pátio na trilha do processo, na dispensa, na fila "Veículos a Notificar" e na
// trilha geral, pelo app real (`/api/v1`), com o serviço default de produção e um papel NOSUPERUSER NOBYPASSRLS.
//
// Pátios A e B ficam na MESMA filial e têm a mesma massa (mesmos prazos, situações e entregas). Assim, qualquer consulta
// sem recorte dobra os números do ator do pátio A, e cada filtro tem sempre uma linha de B pronta para vazar.
// O perfil de jurisdição de B é outro, para o ator de AUTORIDADE enxergar só B.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-F07a-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  const q = async <T>(sql: string, ...args: unknown[]) => (await admin.$queryRawUnsafe(sql, ...args)) as T[];

  type Yard = { yard: string; profile: string; processes: string[]; young: string; dueNotification: string; issued: string; issuedNotification: string };
  type Fixture = {
    tenant: string;
    userA: string; userOrg: string; userNone: string; userBranch: string; userAuthority: string;
    a: Yard; b: Yard; other: Yard;
  };
  let fixture: Fixture;

  async function seed(): Promise<Fixture> {
    const tag = randomUUID().slice(0, 8);
    const [tenant] = await q<{ id: string }>("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text", `f07a-${tag}`);
    const [otherTenant] = await q<{ id: string }>("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text", `f07a-other-${tag}`);
    const [branch] = await q<{ id: string }>("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F07a',$2) RETURNING id::text", tenant!.id, `F${tag}`);
    const [otherBranch] = await q<{ id: string }>("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F07a',$2) RETURNING id::text", otherTenant!.id, `F${tag}`);

    const [rbacRole] = await q<{ id: string }>("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin F07a','TENANT') RETURNING id::text", tenant!.id);
    // Administrador sem alcance gravado vê a empresa inteira: quem é restrito sem linha gravada usa o gestor.
    const [managerRole] = await q<{ id: string }>("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'manager','Gestor F07a','TENANT') RETURNING id::text", tenant!.id);
    for (const permission of ["impound:read", "impound:notify"]) {
      await q("INSERT INTO permissions (key,description) VALUES ($1,$1) ON CONFLICT (key) DO NOTHING", permission);
      for (const role of [rbacRole!, managerRole!]) await q("INSERT INTO role_permissions (role_id,permission_id) SELECT $1::uuid,id FROM permissions WHERE key=$2", role.id, permission);
    }
    async function user(tenantId: string, name: string, branchId?: string, roleId = rbacRole!.id) {
      const [row] = await q<{ id: string }>("INSERT INTO users (tenant_id,branch_id,name,email,status) VALUES ($1::uuid,$2::uuid,$3,$4,'ACTIVE') RETURNING id::text", tenantId, branchId ?? null, name, `f07a-${name}-${tag}@example.com`);
      if (tenantId === tenant!.id) await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenantId, row!.id, roleId);
      return row!.id;
    }

    // Massa de um pátio. Prazos do perfil: proprietário em 10 dias, edital em 30. Os dias de entrada cobrem as cinco
    // janelas da fila: vencida, até 7, 8–14, 15–21 e depois de 21 dias.
    async function yard(tenantId: string, letter: string, channel: string, branchId: string, returnedBy: string): Promise<Yard> {
      const [yardRow] = await q<{ id: string }>("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$3,'Rua Sintética') RETURNING id::text", tenantId, branchId, `Pátio ${letter}`);
      const [profile] = await q<{ id: string }>("INSERT INTO jurisdiction_profiles (tenant_id,name,scope,owner_notif_days,notice_edict_day) VALUES ($1::uuid,$2,'PUBLIC_AGREEMENT',10,30) RETURNING id::text", tenantId, `Perfil ${letter}`);
      const processes: string[] = [];
      const process = async (days: number) => {
        const [row] = await q<{ id: string }>(
          "INSERT INTO impound_processes (tenant_id,profile_id,yard_id,vehicle_plate,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'Autoridade F07a',true,'Teste','ACTIVE_CUSTODY',now() - make_interval(days => $5::int)) RETURNING id::text",
          tenantId, profile!.id, yardRow!.id, `RF7${letter}${days}`, days,
        );
        processes.push(row!.id);
        return row!.id;
      };
      const notification = async (processId: string, kind: string, status: string, days: number) => {
        const issued = status === "ISSUED";
        const at = new Date(Date.now() - days * 86_400_000);
        const [row] = await q<{ id: string }>(
          "INSERT INTO process_notifications (tenant_id,process_id,kind,status,due_at,issued_at,channel,reason) VALUES ($1::uuid,$2::uuid,$3,$4,$5::timestamptz,$6::timestamptz,$7,$8) RETURNING id::text",
          tenantId, processId, kind, status, at, issued ? at : null, issued ? channel : null, status === "WAIVED" || status === "FAILED" ? "Motivo sintético" : null,
        );
        return row!.id;
      };
      const dispatch = (processId: string, notificationId: string, returned: boolean) =>
        q(
          "INSERT INTO process_notification_dispatches (tenant_id,process_id,notification_id,sequence,channel,sent_at,returned_at,result,returned_by) VALUES ($1::uuid,$2::uuid,$3::uuid,1,'POSTAL',now() - interval '9 days',$4::timestamptz,$5,$6::uuid)",
          tenantId, processId, notificationId, returned ? new Date(Date.now() - 2 * 86_400_000) : null, returned ? "ABSENT" : null, returned ? returnedBy : null,
        );

      await process(1);
      await process(5);
      const young = await process(12);
      const dueNotification = await notification(young, "OWNER_INITIAL", "DUE", 2);
      const issued = await process(60);
      const issuedNotification = await notification(issued, "OWNER_INITIAL", "ISSUED", 50);
      await notification(issued, "COMPLEMENTARY_EDICT", "WAIVED", 30);
      await dispatch(issued, issuedNotification, false);
      const failed = await process(61);
      await notification(failed, "OWNER_INITIAL", "FAILED", 51);
      await dispatch(failed, await notification(failed, "COMPLEMENTARY_EDICT", "ISSUED", 31), true);
      return { yard: yardRow!.id, profile: profile!.id, processes, young, dueNotification, issued, issuedNotification };
    }

    const userA = await user(tenant!.id, "a");
    const userOrg = await user(tenant!.id, "org");
    const userNone = await user(tenant!.id, "none", undefined, managerRole!.id);
    const userBranch = await user(tenant!.id, "branch", branch!.id, managerRole!.id);
    const userAuthority = await user(tenant!.id, "authority");
    const userOther = await user(otherTenant!.id, "other");
    // Canais: no pátio A só POSTAL; no B só EDICT. No empate da organização vence EDICT (ordem alfabética).
    const a = await yard(tenant!.id, "A", "POSTAL", branch!.id, userOrg);
    const b = await yard(tenant!.id, "B", "EDICT", branch!.id, userOrg);
    const other = await yard(otherTenant!.id, "C", "EDICT", otherBranch!.id, userOther);
    const grant = (userId: string, type: string, yardId: string | null, profileId: string | null) =>
      q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,jurisdiction_profile_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$2::uuid,$2::uuid)", tenant!.id, userId, type, yardId, profileId);
    await grant(userA, "YARD", a.yard, null);
    await grant(userOrg, "ORGANIZATION", null, null);
    await grant(userAuthority, "AUTHORITY", null, b.profile);
    return { tenant: tenant!.id, userA, userOrg, userNone, userBranch, userAuthority, a, b, other };
  }

  type Body = Record<string, any>;
  async function request(user: string, method: string, path: string, body?: unknown) {
    const response = await fetch(`${base}/api/v1${path}`, { method, headers: { "x-tenant-id": fixture.tenant, "x-user-id": user, "x-role": "tenant_admin", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as Body };
  }
  async function ok(user: string, path: string): Promise<Body> {
    const response = await request(user, "GET", path);
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(response.body)}`);
    return response.body;
  }
  const QUEUE = "/impound-notifications/to-notify";
  const TRAIL = "/impound-notifications";
  const queueProcesses = (body: Body): string[] => body.items.map((item: Body) => item.processId);
  const trailProcesses = (body: Body): string[] => body.items.map((item: Body) => item.vehicle.processId);
  const onlyOf = (yard: Yard, ids: readonly string[], label: string) => {
    assert.ok(ids.length > 0, `${label}: a massa precisa ter linhas do próprio pátio`);
    assert.deepEqual(ids.filter((id) => !yard.processes.includes(id)), [], `${label}: nenhuma linha de outro pátio`);
  };
  const sum = (counts: Record<string, number>) => Object.values(counts).reduce((total, value) => total + value, 0);

  // Foto do que uma escrita recusada poderia mexer, na organização inteira.
  const count = async (table: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id=$1::uuid`, fixture.tenant))[0]!.n;
  const snapshot = async () => ({
    notifications: await q("SELECT id::text,status,reason,updated_by::text,updated_at FROM process_notifications WHERE tenant_id=$1::uuid ORDER BY id", fixture.tenant),
    processes: await q("SELECT id::text,custody_seq_head,custody_hash_head,updated_at FROM impound_processes WHERE tenant_id=$1::uuid ORDER BY id", fixture.tenant),
    events: await count("custody_events"),
    dispatches: await count("process_notification_dispatches"),
    audit: await count("audit_logs"),
    outbox: await count("impound_outbox_events"),
  });

  test("T-F07a-WIRE-DB setup: app real, serviço default Prisma e papel sem bypass", async () => {
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url));
    const [posture] = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    fixture = await seed();
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/services/core-saas.service.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("T-F07a-WIRE-DB/default: as portas do serviço default respondem 200 no pátio do ator", async () => {
    for (const path of [
      `/impound-processes/${fixture.a.issued}/notifications`,
      `/impound-processes/${fixture.a.issued}/notifications/${fixture.a.issuedNotification}/dispatches`,
      QUEUE,
      TRAIL,
    ]) await ok(fixture.userA, path);
  });

  test("T-F07a-DB/list: pátio B, outra organização e id inexistente respondem o mesmo 404", async () => {
    const path = (id: string) => `/impound-processes/${id}/notifications`;
    const own = await ok(fixture.userA, path(fixture.a.issued));
    assert.deepEqual(own.items.map((item: Body) => item.kind).sort(), ["COMPLEMENTARY_EDICT", "OWNER_INITIAL"]);
    const denied = [];
    for (const id of [randomUUID(), fixture.b.issued, fixture.other.issued]) denied.push(await request(fixture.userA, "GET", path(id)));
    for (const item of denied) {
      assert.equal(item.status, 404, JSON.stringify(item.body));
      assert.deepEqual(item.body, denied[0]!.body);
    }
    assert.match(JSON.stringify(denied[0]!.body), /NOTIFICATION_PROCESS_NOT_FOUND/);
    // Sem concessão: nem o pátio A. Autoridade do perfil de B: só B. Filial e organização: os dois pátios.
    assert.equal((await request(fixture.userNone, "GET", path(fixture.a.issued))).status, 404);
    assert.equal((await request(fixture.userAuthority, "GET", path(fixture.a.issued))).status, 404);
    await ok(fixture.userAuthority, path(fixture.b.issued));
    for (const user of [fixture.userBranch, fixture.userOrg]) for (const id of [fixture.a.issued, fixture.b.issued]) await ok(user, path(id));
  });

  test("T-F07a-DB/to-notify: a fila e as contagens do pátio A não trazem o pátio B", async () => {
    const own = await ok(fixture.userA, `${QUEUE}?pageSize=100`);
    onlyOf(fixture.a, queueProcesses(own), "fila");
    const organization = await ok(fixture.userOrg, `${QUEUE}?pageSize=100`);
    assert.equal(own.total, own.items.length);
    assert.equal(organization.total, own.total * 2, "a organização vê os dois pátios, de massa igual");
    for (const [key, value] of Object.entries(own.counts as Record<string, number>)) {
      assert.ok(value > 0, `contagem ${key} exercida`);
      assert.equal(organization.counts[key], value * 2, `contagem ${key} só do pátio A`);
    }
    assert.equal((await ok(fixture.userBranch, `${QUEUE}?pageSize=100`)).total, organization.total, "filial = os dois pátios dela");
    onlyOf(fixture.b, queueProcesses(await ok(fixture.userAuthority, `${QUEUE}?pageSize=100`)), "fila da autoridade");
  });

  test("T-F07a-DB/preferred-channel: o canal preferido é o do próprio alcance", async () => {
    assert.equal((await ok(fixture.userOrg, QUEUE)).preferredChannel, "EDICT");
    assert.equal((await ok(fixture.userA, QUEUE)).preferredChannel, "POSTAL");
    assert.equal((await ok(fixture.userAuthority, QUEUE)).preferredChannel, "EDICT");
  });

  test("T-F07a-DB/trail: os itens da trilha são só do pátio A", async () => {
    onlyOf(fixture.a, trailProcesses(await ok(fixture.userA, `${TRAIL}?pageSize=100`)), "trilha");
    onlyOf(fixture.b, trailProcesses(await ok(fixture.userAuthority, `${TRAIL}?pageSize=100`)), "trilha da autoridade");
    assert.equal((await ok(fixture.userOrg, `${TRAIL}?pageSize=100`)).items.length, 10);
    assert.equal((await ok(fixture.userBranch, `${TRAIL}?pageSize=100`)).items.length, 10);
  });

  test("T-F07a-DB/trilha-counts: total, situação e entrega contam só o pátio A", async () => {
    const own = await ok(fixture.userA, TRAIL);
    assert.equal(own.total, 5, "total");
    assert.deepEqual(own.counts, { DUE: 1, ISSUED: 2, WAIVED: 1, FAILED: 1 }, "por situação");
    assert.deepEqual(own.deliveryCounts, { awaitingReturn: 1, returnedUndelivered: 1 }, "por entrega");
    const organization = await ok(fixture.userOrg, TRAIL);
    assert.equal(organization.total, 10);
    assert.deepEqual(organization.counts, { DUE: 2, ISSUED: 4, WAIVED: 2, FAILED: 2 });
    assert.deepEqual(organization.deliveryCounts, { awaitingReturn: 2, returnedUndelivered: 2 });
  });

  test("T-F07a-DB/no-grant: sem concessão, fila e trilha vazias e todas as contagens em zero", async () => {
    const queue = await ok(fixture.userNone, QUEUE);
    assert.deepEqual(queue.items, []);
    assert.equal(queue.total, 0);
    assert.equal(sum(queue.counts), 0);
    assert.equal(queue.preferredChannel, null);
    const trail = await ok(fixture.userNone, TRAIL);
    assert.deepEqual(trail.items, []);
    assert.equal(trail.total, 0);
    assert.equal(sum(trail.counts), 0);
    assert.equal(sum(trail.deliveryCounts), 0);
  });

  // Cada filtro é aplicado DENTRO do recorte: com ele presente, o ator do pátio A segue vendo exatamente a metade dele.
  async function filtered(route: typeof QUEUE | typeof TRAIL, params: string) {
    const path = `${route}?pageSize=100&${params}`;
    const own = await ok(fixture.userA, path);
    onlyOf(fixture.a, route === QUEUE ? queueProcesses(own) : trailProcesses(own), path);
    assert.equal(own.total, own.items.length, `${path}: total`);
    const organization = await ok(fixture.userOrg, path);
    assert.equal(organization.total, own.total * 2, `${path}: a organização tem a linha de B que o recorte esconde`);
    for (const key of Object.keys(own.counts)) assert.equal(organization.counts[key], own.counts[key] * 2, `${path}: contagem ${key}`);
    for (const key of Object.keys(own.deliveryCounts ?? {})) assert.equal(organization.deliveryCounts[key], own.deliveryCounts[key] * 2, `${path}: entrega ${key}`);
    const none = await ok(fixture.userNone, path);
    assert.equal(none.total, 0, `${path}: sem concessão`);
    assert.equal(sum(none.counts), 0, `${path}: contagens sem concessão`);
  }

  test("T-F07a-DB/filter-kind: o tipo filtra dentro do recorte, na fila e na trilha", async () => {
    for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"]) {
      await filtered(QUEUE, `kind=${kind}`);
      await filtered(TRAIL, `kind=${kind}`);
    }
  });

  test("T-F07a-DB/filter-window: a janela de prazo filtra dentro do recorte", async () => {
    for (const window of ["overdue", "due_soon", "due_8_14", "due_15_21", "due_after_21"]) await filtered(QUEUE, `window=${window}`);
    await filtered(QUEUE, "window=overdue&kind=OWNER_INITIAL&plate=RF7");
  });

  test("T-F07a-DB/filter-plate: a placa de outro pátio não aparece nem conta", async () => {
    for (const route of [QUEUE, TRAIL] as const) {
      await filtered(route, "plate=RF7");
      const hidden = await ok(fixture.userA, `${route}?plate=RF7B`);
      assert.deepEqual(hidden.items, []);
      assert.equal(hidden.total, 0);
      assert.equal(sum(hidden.counts), 0);
    }
  });

  test("T-F07a-DB/filter-status: a situação filtra dentro do recorte", async () => {
    for (const status of ["DUE", "ISSUED", "WAIVED", "FAILED"]) await filtered(TRAIL, `status=${status}`);
  });

  test("T-F07a-DB/filter-delivery: a entrega filtra dentro do recorte", async () => {
    for (const delivery of ["awaiting_return", "returned_undelivered"]) await filtered(TRAIL, `delivery=${delivery}`);
    await filtered(TRAIL, "delivery=awaiting_return&status=ISSUED&kind=OWNER_INITIAL&plate=RF7");
  });

  test("T-F07a-DB/filter-page: percorrer as páginas nunca traz o pátio B e o total não muda", async () => {
    for (const [route, idsOf] of [[QUEUE, queueProcesses], [TRAIL, trailProcesses]] as const) {
      const whole = await ok(fixture.userA, `${route}?pageSize=100`);
      const seen: string[] = [];
      for (let page = 1; page <= whole.total; page += 1) {
        const slice = await ok(fixture.userA, `${route}?page=${page}&pageSize=1`);
        assert.equal(slice.total, whole.total, `${route} página ${page}: total`);
        assert.equal(slice.items.length, 1);
        onlyOf(fixture.a, idsOf(slice), `${route} página ${page}`);
        seen.push(...idsOf(slice));
      }
      assert.deepEqual([...seen].sort(), [...idsOf(whole)].sort());
      assert.deepEqual((await ok(fixture.userA, `${route}?page=${whole.total + 1}&pageSize=1`)).items, []);
    }
  });

  test("T-F07a-DB/cap: mais candidatos de B que o teto não escondem os de A", async () => {
    // O teto é de 50.000 processos. A massa entra e sai na MESMA transação (rollback), para não aparecer às outras
    // suítes que varrem organizações neste banco; por isso a consulta é a do repositório, e não a rota.
    const { PrismaNotificationRepository } = await import("../src/modules/impound/impound.notifications-prisma.repository.js");
    const rollback = new Error("rollback da massa do teto");
    const scopeA = { allowedBranchIds: [], allowedYardIds: [fixture.a.yard], allowedProfileIds: [] };
    let own: { candidates: string[]; notifications: string[] } | undefined;
    let organizationWide: string[] = [];
    await assert.rejects(
      admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          "INSERT INTO impound_processes (tenant_id,profile_id,yard_id,vehicle_plate,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at) SELECT $1::uuid,$2::uuid,$3::uuid,'RF7BCAP','Autoridade F07a',true,'Teste','ACTIVE_CUSTODY',now() - interval '400 days' + make_interval(secs => g) FROM generate_series(1,50001) g",
          fixture.tenant, fixture.b.profile, fixture.b.yard,
        );
        const repository = new PrismaNotificationRepository(tx);
        const snapshotA = await repository.loadToNotifySnapshot(fixture.tenant, scopeA);
        own = { candidates: snapshotA.candidates.map((item) => item.processId), notifications: snapshotA.notifications.map((item) => item.processId) };
        organizationWide = (await repository.loadToNotifySnapshot(fixture.tenant, {})).candidates.map((item) => item.processId);
        throw rollback;
      }, { maxWait: 60_000, timeout: 180_000 }),
      (error) => error === rollback,
    );
    assert.equal(organizationWide.length, 50_000, "o teto continua valendo");
    assert.deepEqual(organizationWide.filter((id) => fixture.a.processes.includes(id)), [], "sem recorte, o teto esconderia o pátio A");
    assert.deepEqual([...own!.candidates].sort(), [...fixture.a.processes].sort());
    onlyOf(fixture.a, own!.notifications, "notificações do retrato");
  });

  test("T-F07a-NO-READER-DB: serviço Prisma sem leitor responde 503 e nada muda, nem para a organização inteira", async () => {
    const [{ NotificationService }, { NotificationDispatchService }, { RlsPrismaNotificationRepository }, { RlsPrismaNotificationDispatchRepository }] = await Promise.all([
      import("../src/modules/impound/impound.notifications.service.js"), import("../src/modules/impound/impound.notification-dispatch.service.js"),
      import("../src/modules/impound/impound.notifications-prisma.repository.js"), import("../src/modules/impound/impound.notification-dispatch-prisma.repository.js"),
    ]);
    const client: PrismaClient = role!.client;
    const notifications = new RlsPrismaNotificationRepository(client);
    const dispatches = new NotificationDispatchService(new RlsPrismaNotificationDispatchRepository(client), notifications, {} as never);
    const service = new NotificationService(notifications, dispatches);
    const actor = { tenantId: fixture.tenant, userId: fixture.userOrg, roles: ["tenant_admin"], permissions: ["impound:read", "impound:notify"] };
    const unavailable = (error: unknown) => (error as { statusCode?: number }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable";
    const before = await snapshot();
    await assert.rejects(service.list(actor, fixture.a.issued), unavailable);
    await assert.rejects(service.listToNotify(actor, {}), unavailable);
    await assert.rejects(service.listTrail(actor, {}), unavailable);
    await assert.rejects(service.waive(actor, fixture.a.young, fixture.a.dueNotification, { reason: "Motivo" }), unavailable);
    await assert.rejects(service.issue(actor, fixture.a.young, fixture.a.dueNotification, { channel: "POSTAL" }), unavailable);
    await assert.rejects(dispatches.list(actor, fixture.a.issued, fixture.a.issuedNotification), unavailable);
    await assert.rejects(dispatches.create(actor, fixture.a.issued, fixture.a.issuedNotification, { channel: "POSTAL" }), unavailable);
    assert.deepEqual(await snapshot(), before);
  });

  test("T-F07a-DB/waive: dispensar no pátio B responde o 404 do inexistente e nada é gravado", async () => {
    const path = (yard: Yard, processId = yard.young) => `/impound-processes/${processId}/notifications/${yard.dueNotification}/waive`;
    const body = { reason: "Proprietário regularizou" };
    const before = await snapshot();
    const denied = [
      await request(fixture.userA, "POST", path(fixture.a, randomUUID()), body),
      await request(fixture.userA, "POST", path(fixture.b), body),
      await request(fixture.userA, "POST", path(fixture.other), body),
      await request(fixture.userNone, "POST", path(fixture.a), body),
      await request(fixture.userAuthority, "POST", path(fixture.a), body),
    ];
    for (const item of denied) {
      assert.equal(item.status, 404, JSON.stringify(item.body));
      assert.deepEqual(item.body, denied[0]!.body);
    }
    assert.match(JSON.stringify(denied[0]!.body), /NOTIFICATION_PROCESS_NOT_FOUND/);
    assert.deepEqual(await snapshot(), before);
    const own = await request(fixture.userA, "POST", path(fixture.a), body);
    assert.equal(own.status, 200, JSON.stringify(own.body));
    const authority = await request(fixture.userAuthority, "POST", path(fixture.b), body);
    assert.equal(authority.status, 200, JSON.stringify(authority.body));
    const rows = await q<{ status: string }>("SELECT status FROM process_notifications WHERE id IN ($1::uuid,$2::uuid)", fixture.a.dueNotification, fixture.b.dueNotification);
    assert.deepEqual(rows.map((row) => row.status), ["WAIVED", "WAIVED"]);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin.$disconnect();
  });
}
