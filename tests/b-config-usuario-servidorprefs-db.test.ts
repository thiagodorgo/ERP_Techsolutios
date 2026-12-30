// B-CONFIGURACOES-USUARIO (F6, servidor) — defaultYard, listColumns e mutedNotifications medidos pela ROTA com
// Postgres real sob papel efêmero NOSUPERUSER NOBYPASSRLS (RLS de verdade), e o respeito das silenciadas medido no
// SQL do repositório Prisma de notificações. Sem migração: tudo em `User.ui_preferences`, chave `account`.
//
//   T-F6-PATIO-db-1   defaultYard: só pátio visível (alcance gravado); outra organização e inexistente dão 422 · CA-F6-TRABALHO
//   T-F6-PATIO-db-2   perdeu o acesso ⇒ GET ignora; o gravado não some                                        · CA-F6-TRABALHO
//   T-F6-COLUNAS-db   listColumns: ida e volta no JSONB, lista fechada, leitura sanitizada                    · CA-F6-TRABALHO
//   T-F6-AVISOS-db    mutedNotifications gravadas; o SQL do sino/contagem/central respeita; crítico nunca sai;
//                     read-all não toca nas silenciadas                                                       · CA-F6-AVISOS
//
// NÃO MEDIDO na máquina (banco só na janela) — roda no CI do GitHub (job backend-postgres).
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

if (!url) {
  test("B-CONFIG-USUARIO servidorprefs db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const admin: PrismaClient = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const tenantIds: string[] = [];
  const suffix = randomUUID().slice(0, 8);

  type Seed = { id: string; tenantId: string; name: string; roles: string[] };
  const people: Record<string, Seed> = {};
  let yardX1 = "";
  let yardX2 = "";
  let yardY1 = "";
  let signToken: (seed: Seed) => Promise<string>;
  // Serviço de notificações com o repositório Prisma (SQL real), montado no before.
  let notifService: {
    listMyNotifications(actor: unknown, filters?: Record<string, unknown>): Promise<readonly { id: string; type: string; severity: string; status: string }[]>;
    countUnread(actor: unknown): Promise<number>;
    markAllAsRead(actor: unknown): Promise<number>;
  };
  let notifRepoCreate: (input: Record<string, unknown>) => Promise<{ id: string }>;

  async function call(person: Seed, method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { authorization: `Bearer ${await signToken(person)}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${baseUrl}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, text, json: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  async function stored(userId: string): Promise<Record<string, any> | null> {
    const rows = await admin.$queryRaw<Array<{ ui_preferences: Record<string, any> | null }>>`SELECT ui_preferences FROM users WHERE id = ${userId}::uuid`;
    return rows[0]?.ui_preferences ?? null;
  }

  async function clearOwn(): Promise<void> {
    if (tenantIds.length === 0) return;
    const where = { tenant_id: { in: [...tenantIds] } };
    await admin.notification.deleteMany({ where });
    await admin.userAccessScope.deleteMany({ where });
    await admin.userRoleAssignment.deleteMany({ where });
    await admin.role.deleteMany({ where: { tenant_id: where.tenant_id } });
    await admin.auditLog.deleteMany({ where });
    await admin.user.deleteMany({ where });
    await admin.yard.deleteMany({ where });
    await admin.branch.deleteMany({ where: { tenant_id: { in: [...tenantIds] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [...tenantIds] } } });
  }

  before(async () => {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    signToken = (seed) => signAccessToken({ user_id: seed.id, tenant_id: seed.tenantId, email: `${seed.name}@example.invalid`, roles: seed.roles });

    const tenantOf = async (letter: string) => {
      const tenant = await admin.tenant.create({ data: { name: `Organização Prefs ${letter} ${suffix}`, slug: `prefs-${letter.toLowerCase()}-${suffix}` } });
      tenantIds.push(tenant.id);
      return tenant.id;
    };
    const X = await tenantOf("X");
    const Y = await tenantOf("Y");
    const yardOf = async (tenantId: string, name: string) =>
      (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name, address: "Rua A", address_city: "Cidade", address_state: "SP" } })).id;
    yardX1 = await yardOf(X, `Pátio X1 ${suffix}`);
    yardX2 = await yardOf(X, `Pátio X2 ${suffix}`);
    yardY1 = await yardOf(Y, `Pátio Y1 ${suffix}`);

    const userOf = async (key: string, tenantId: string, name: string, roles = ["operator"]) => {
      const user = await admin.user.create({ data: { tenant_id: tenantId, name, email: `prefs-${key}-${suffix}@example.invalid`, status: "active" } });
      people[key] = { id: user.id, tenantId, name, roles };
      return user;
    };
    // Restrita: alcance gravado SÓ no yardX1.
    const xR = await userOf("xR", X, `Rita Prefs ${suffix}`);
    await admin.userAccessScope.create({ data: { tenant_id: X, user_id: xR.id, scope_type: "YARD", yard_id: yardX1, created_by: xR.id, updated_by: xR.id } });
    // Ampla: administrador com alcance ORGANIZATION gravado.
    const xA = await userOf("xA", X, `Ampla Prefs ${suffix}`);
    await admin.userAccessScope.create({ data: { tenant_id: X, user_id: xA.id, scope_type: "ORGANIZATION", created_by: xA.id, updated_by: xA.id } });
    await userOf("yU", Y, `Yuri Prefs ${suffix}`);

    role = await createEphemeralRole(admin, url);
    // O cliente global vira o papel efêmero ANTES de qualquer import que abra o Prisma da casa.
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const client = role.client;

    const [{ default: express }, { attachAuthenticatedActor }, { createAccountRouter }, accountServiceModule, notifRepoModule, notifServiceModule] = await Promise.all([
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/account/account.routes.js"),
      import("../src/modules/account/account.service.js"),
      import("../src/modules/notifications/notification-prisma.repository.js"),
      import("../src/modules/notifications/notification.service.js"),
    ]);
    const store = new accountServiceModule.PrismaAccountStore(client);
    const service = new accountServiceModule.AccountService(store);
    const app = express();
    app.use(express.json());
    app.use("/api/v1", attachAuthenticatedActor(), createAccountRouter(async () => service));
    server = app.listen(0, "127.0.0.1");
    baseUrl = `${await getBaseUrl(server)}/api/v1`;

    // Notificações: repositório Prisma real + o MESMO resolver da raiz (preferências da própria conta, normalizadas).
    const repository = await notifRepoModule.createPrismaNotificationRepository();
    notifRepoCreate = (input) => repository.create(input as never);
    notifService = new notifServiceModule.NotificationService(repository, undefined, undefined, undefined, async (actor: { tenantId: string; userId: string }) => {
      const prefs = await store.loadPreferences({ tenantId: actor.tenantId, userId: actor.userId });
      return prefs?.mutedNotifications ?? [];
    });
  });

  after(async () => {
    try {
      if (server) await closeServer(server);
      await clearOwn();
    } finally {
      try { if (role) await role.drop(); } finally { await admin.$disconnect(); }
    }
  });

  test("B-CONFIG F6 T-F6-PATIO-db-1: defaultYard só grava pátio que a pessoa enxerga na organização dela", async () => {
    const { xR, xA, yU } = people;
    const ok = await call(xR, "PATCH", "/me/preferences", { defaultYard: yardX1 });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.defaultYard, yardX1);
    assert.equal((await stored(xR.id))?.account?.defaultYard, yardX1, "gravado no JSONB da conta");

    const foraDoAlcance = await call(xR, "PATCH", "/me/preferences", { defaultYard: yardX2 });
    assert.equal(foraDoAlcance.status, 422);
    assert.equal(foraDoAlcance.json.error.reason, "invalid_preference");
    assert.equal((await stored(xR.id))?.account?.defaultYard, yardX1, "recusado não muda o gravado");

    const outraOrg = await call(xR, "PATCH", "/me/preferences", { defaultYard: yardY1 });
    assert.equal(outraOrg.status, 422, "pátio de outra organização nunca é visível");
    const outraOrgAmpla = await call(xA, "PATCH", "/me/preferences", { defaultYard: yardY1 });
    assert.equal(outraOrgAmpla.status, 422);
    const yNoX = await call(yU, "PATCH", "/me/preferences", { defaultYard: yardX1 });
    assert.equal(yNoX.status, 422);

    const ampla = await call(xA, "PATCH", "/me/preferences", { defaultYard: yardX2 });
    assert.equal(ampla.status, 200, "ORGANIZATION vê qualquer pátio existente da organização");
    const fantasma = await call(xA, "PATCH", "/me/preferences", { defaultYard: randomUUID() });
    assert.equal(fantasma.status, 422, "pátio inexistente não vale nem para ampla");
  });

  test("B-CONFIG F6 T-F6-PATIO-db-2: perdeu o acesso ⇒ GET ignora o gravado (e o gravado não some)", async () => {
    const { xR } = people;
    assert.equal((await call(xR, "GET", "/me/preferences")).json.data.defaultYard, yardX1);
    // Revoga o alcance do yardX1 e dá só o yardX2.
    await admin.userAccessScope.deleteMany({ where: { tenant_id: xR.tenantId, user_id: xR.id } });
    await admin.userAccessScope.create({ data: { tenant_id: xR.tenantId, user_id: xR.id, scope_type: "YARD", yard_id: yardX2, created_by: xR.id, updated_by: xR.id } });
    const read = await call(xR, "GET", "/me/preferences");
    assert.equal(read.status, 200);
    assert.equal(read.json.data.defaultYard, undefined, "a leitura ignora o pátio perdido");
    assert.equal((await stored(xR.id))?.account?.defaultYard, yardX1, "o gravado não foi apagado (decoração não concede acesso)");
    const volta = await call(xR, "PATCH", "/me/preferences", { defaultYard: yardX2 });
    assert.equal(volta.status, 200);
    assert.equal(volta.json.data.defaultYard, yardX2);
  });

  test("B-CONFIG F6 T-F6-COLUNAS-db: listColumns ida e volta no JSONB, lista fechada e leitura sanitizada", async () => {
    const { xR } = people;
    const gravou = await call(xR, "PATCH", "/me/preferences", {
      listColumns: { "patios-processos": ["seal", "chassis"], "patios-saidas-judicial": ["courtCase", "term", "exitAt", "days"] },
    });
    assert.equal(gravou.status, 200);
    assert.deepEqual(gravou.json.data.listColumns, { "patios-processos": ["seal", "chassis"], "patios-saidas-judicial": ["courtCase", "term", "exitAt", "days"] });
    assert.equal((await call(xR, "GET", "/me/preferences")).json.data.listColumns["patios-processos"].length, 2);
    assert.deepEqual((await stored(xR.id))?.account?.listColumns?.["patios-saidas-judicial"], ["courtCase", "term", "exitAt", "days"], "as outras chaves da conta sobrevivem à gravação parcial");
    const outraLista = await call(xR, "PATCH", "/me/preferences", { listColumns: { "acervo-legado": ["nome"] } });
    assert.equal(outraLista.status, 200);
    assert.deepEqual(outraLista.json.data.listColumns, {
      "patios-processos": ["seal", "chassis"],
      "patios-saidas-judicial": ["courtCase", "term", "exitAt", "days"],
      "acervo-legado": ["nome"],
    }, "alterar uma lista mantém as outras");
    assert.deepEqual((await stored(xR.id))?.account?.listColumns, outraLista.json.data.listColumns);

    for (const corpo of [
      { listColumns: { "lista-fantasma": [] } },
      { listColumns: { "patios-processos": ["coluna-fantasma"] } },
      { listColumns: { "patios-processos": ["courtCase"] } },
      { listColumns: { "patios-processos": Array.from({ length: 25 }, () => "seal") } },
    ]) {
      const recusa = await call(xR, "PATCH", "/me/preferences", corpo);
      assert.equal(recusa.status, 422, JSON.stringify(corpo));
      assert.equal(recusa.json.error.reason, "invalid_preference");
    }

    // Dado editado à mão: a leitura devolve só o que está nas listas fechadas.
    await admin.$executeRaw`UPDATE users SET ui_preferences = jsonb_set(ui_preferences, '{account,listColumns}', '{"lista-fantasma":["x"],"acervo-legado":["nome","hack","nome"]}'::jsonb) WHERE id = ${xR.id}::uuid`;
    const read = await call(xR, "GET", "/me/preferences");
    assert.deepEqual(read.json.data.listColumns, { "acervo-legado": ["nome"] });

    const reset = await call(xR, "PATCH", "/me/preferences", { listColumns: null });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.data.listColumns, undefined);
    assert.equal((await stored(xR.id))?.account?.listColumns, undefined);
    assert.equal((await stored(xR.id))?.account?.defaultYard, yardX2, "null reseta só a chave pedida");
  });

  test("B-CONFIG F6 T-F6-AVISOS-db: silenciadas saem do sino e da contagem no SQL; crítico nunca sai; read-all não toca nelas", async () => {
    const { xR, xA } = people;
    const gravou = await call(xR, "PATCH", "/me/preferences", { mutedNotifications: ["fine.due", "approval.approved"] });
    assert.equal(gravou.status, 200);
    assert.deepEqual((await stored(xR.id))?.account?.mutedNotifications, ["fine.due", "approval.approved"]);
    const recusa = await call(xR, "PATCH", "/me/preferences", { mutedNotifications: ["fine.due", "approval.rejected"] });
    assert.equal(recusa.status, 422, "aprovação reprovada nunca se silencia");
    assert.deepEqual((await stored(xR.id))?.account?.mutedNotifications, ["fine.due", "approval.approved"], "recusado não muda o gravado");

    const actor = { tenantId: xR.tenantId, userId: xR.id, roles: [], permissions: [] };
    const base = { tenantId: xR.tenantId, recipientUserId: xR.id, message: "m" };
    const multaInfo = await notifRepoCreate({ ...base, type: "fine.due", title: "Multa info", severity: "info" });
    const multaCritica = await notifRepoCreate({ ...base, type: "fine.due", title: "Multa crítica", severity: "critical" });
    const concedida = await notifRepoCreate({ ...base, type: "approval.approved", title: "Concedida", severity: "info" });
    const reprovada = await notifRepoCreate({ ...base, type: "approval.rejected", title: "Reprovada", severity: "info" });

    // SINO (padrão = exclude): mesmas regras da lista valem para a contagem (SQL: type notIn ∧ severity ≠ critical).
    const sino = await notifService.listMyNotifications(actor);
    const idsSino = sino.map((n) => n.id);
    assert.ok(!idsSino.includes(multaInfo.id) && !idsSino.includes(concedida.id), "silenciadas saem do sino");
    assert.ok(idsSino.includes(multaCritica.id), "crítica nunca sai do sino");
    assert.ok(idsSino.includes(reprovada.id), "não-silenciável segue no sino");
    assert.equal(await notifService.countUnread(actor), 2, "contagem = mesmo filtro da lista");

    // CENTRAL: include não perde nada; only lista as silenciadas (filtro "Silenciadas").
    const tudo = await notifService.listMyNotifications(actor, { muted: "include" });
    assert.equal(tudo.length, 4);
    const soSilenciadas = await notifService.listMyNotifications(actor, { muted: "only" });
    assert.deepEqual(soSilenciadas.map((n) => n.id).sort(), [multaInfo.id, concedida.id].sort());

    // read-all marca só o que o sino mostra; as silenciadas seguem unread (nada se perde).
    assert.equal(await notifService.markAllAsRead(actor), 2);
    const aindaUnread = await notifService.listMyNotifications(actor, { muted: "only", status: "unread" });
    assert.equal(aindaUnread.length, 2);

    // Outra pessoa da mesma organização não herda o silêncio.
    await notifRepoCreate({ tenantId: xA.tenantId, recipientUserId: xA.id, type: "fine.due", title: "Multa da ampla", message: "m", severity: "info" });
    const actorA = { tenantId: xA.tenantId, userId: xA.id, roles: [], permissions: [] };
    assert.equal(await notifService.countUnread(actorA), 1);
    assert.equal((await notifService.listMyNotifications(actorA)).length, 1);
  });
}
