// B-SEG-RECORTE-PATIO (F02) — tabelas de preço com recorte de filial, no PostgreSQL real, sob papel efêmero
// NOSUPERUSER NOBYPASSRLS, pelo app inteiro (`createApp`) e pela fábrica default de produção.
// Regra do dono: quem só tem o pátio A da filial X lê as tabelas de X e as gerais; gravar em X exige a filial X ou a
// organização; gravar na geral exige a organização. Fora do alcance = 404 uniforme; visível sem poder editar = 403.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

import { assertYardFixturePhase, historicalYardFixture, runHistoricalYardFixture } from "./helpers/yard-branch-f10-drill.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-F02-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  type Json = Record<string, any>;
  type Reply = { readonly status: number; readonly body: Json };
  type User = "yardA" | "yardNoBranch" | "branchX" | "branchEmpty" | "legacyX" | "org" | "none";
  type Table = "x1" | "x2" | "y1" | "y2" | "global" | "other";

  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  const seed = { tenant: "", other: "", branchX: "", branchY: "", users: {} as Record<User, string>, tables: {} as Record<Table, string> };

  const q = async <T>(sql: string, ...args: unknown[]) => (await admin.$queryRawUnsafe(sql, ...args)) as T[];
  const id = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(`${sql} RETURNING id::text`, ...args))[0]!.id;

  async function seedDatabase(): Promise<void> {
    const tag = randomUUID().slice(0, 8);
    seed.tenant = await id("INSERT INTO tenants (name,slug) VALUES ($1,$1)", `f02-${tag}`);
    seed.other = await id("INSERT INTO tenants (name,slug) VALUES ($1,$1)", `f02-other-${tag}`);
    const branch = (name: string) => id("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,$2,$3)", seed.tenant, `Filial ${name}`, `${name}${tag}`);
    seed.branchX = await branch("X");
    seed.branchY = await branch("Y");
    const branchEmpty = await branch("W");
    const yard = (name: string, branchId: string | null) => id("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$3,'Rua F02')", seed.tenant, branchId, name);
    const yardA = await yard("Pátio A", seed.branchX);
    await yard("Pátio B", seed.branchY);
    const yardNoBranch = historicalYardFixture
      ? await yard("Pátio sem filial", null)
      : await yard("Pátio de filial sem tabelas", await branch("SEM-TABELAS"));

    const table = (tenantId: string, name: string, branchId: string | null, status: string, active: boolean, description: string | null) =>
      id("INSERT INTO price_tables (tenant_id,name,branch_id,status,is_active,description) VALUES ($1::uuid,$2,$3::uuid,$4,$5,$6)", tenantId, name, branchId, status, active, description);
    seed.tables.x1 = await table(seed.tenant, "Guincho X", seed.branchX, "published", true, "noturno");
    seed.tables.x2 = await table(seed.tenant, "Diaria X", seed.branchX, "draft", false, null);
    seed.tables.y1 = await table(seed.tenant, "Guincho Y", seed.branchY, "published", true, "noturno");
    seed.tables.y2 = await table(seed.tenant, "Diaria Y", seed.branchY, "draft", false, null);
    seed.tables.global = await table(seed.tenant, "Guincho geral", null, "published", true, null);
    seed.tables.other = await table(seed.other, "Guincho de outra", null, "published", true, "noturno");

    const rbacRole = await id("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin F02','TENANT')", seed.tenant);
    // Todo ator tem as três chaves da rota: o 403 daqui é de alcance, nunca de permissão ausente.
    for (const permission of ["price_tables:read", "price_tables:create", "price_tables:update"]) {
      await q("INSERT INTO permissions (key,description) VALUES ($1,$1) ON CONFLICT (key) DO NOTHING", permission);
      await q("INSERT INTO role_permissions (role_id,permission_id) SELECT $1::uuid, id FROM permissions WHERE key=$2", rbacRole, permission);
    }
    const user = async (name: User, branchId: string | null = null) => {
      const userId = await id("INSERT INTO users (tenant_id,branch_id,name,email,status) VALUES ($1::uuid,$2::uuid,$3,$4,'ACTIVE')", seed.tenant, branchId, name, `f02-${name}-${tag}@example.test`);
      await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", seed.tenant, userId, rbacRole);
      seed.users[name] = userId;
      return userId;
    };
    const grant = (userId: string, type: string, branchId: string | null, yardId: string | null) =>
      q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,branch_id,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$2::uuid,$2::uuid)", seed.tenant, userId, type, branchId, yardId);
    await grant(await user("yardA"), "YARD", null, yardA);
    await grant(await user("yardNoBranch"), "YARD", null, yardNoBranch);
    await grant(await user("branchX"), "BRANCH", seed.branchX, null);
    await grant(await user("branchEmpty"), "BRANCH", branchEmpty, null);
    await grant(await user("org"), "ORGANIZATION", null, null);
    await user("legacyX", seed.branchX);
    await user("none");
  }

  async function call(user: User, method: string, path: string, body?: Json): Promise<Reply> {
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { "x-tenant-id": seed.tenant, "x-user-id": seed.users[user], "x-role": "tenant_admin", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Json };
  }

  async function list(user: User, query = ""): Promise<{ readonly names: string[]; readonly total: number }> {
    const reply = await call(user, "GET", `/price-tables${query}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return { names: (reply.body.items as Json[]).map((item) => item.name as string).sort(), total: reply.body.pagination.total as number };
  }

  /** Estado gravado das duas organizações: linhas inteiras das tabelas e contagem da trilha. */
  async function snapshot(): Promise<unknown> {
    const tenants = [seed.tenant, seed.other];
    return {
      tables: await q("SELECT to_jsonb(p) AS row FROM price_tables p WHERE tenant_id = ANY($1::uuid[]) ORDER BY id", tenants),
      audit: await q("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = ANY($1::uuid[])", tenants),
    };
  }

  async function assertForbiddenWithoutWrite(user: User, method: string, path: string, body: Json, label: string): Promise<void> {
    const before = await snapshot();
    const reply = await call(user, method, path, body);
    assert.equal(reply.status, 403, `${label}: ${JSON.stringify(reply.body)}`);
    assert.equal(reply.body.error.reason, "branch_scope_forbidden", label);
    assert.deepEqual(await snapshot(), before, `${label}: nada gravado`);
  }

  async function assertUniformNotFound(user: User, method: string, target: string, body?: Json): Promise<void> {
    const before = await snapshot();
    const denied = await call(user, method, `/price-tables/${target}`, body);
    const unknown = await call(user, method, `/price-tables/${randomUUID()}`, body);
    assert.equal(denied.status, 404, `${user} ${method}: ${JSON.stringify(denied.body)}`);
    assert.deepEqual(denied, unknown, `${user} ${method}: igual ao de id desconhecido`);
    assert.deepEqual(await snapshot(), before, `${user} ${method}: nada gravado`);
  }

  const newTable = (branchId?: string): Json => ({
    name: `Nova ${randomUUID()}`,
    valid_from: "2027-01-01",
    scope: "PRIVATE_CONTRACT",
    ...(branchId ? { branch_id: branchId } : {}),
  });
  const VISIBLE_TO_X = ["Diaria X", "Guincho X", "Guincho geral"];

  test("T-F02-WIRE-DB setup: app real, fábrica default e papel sem bypass", async () => {
    await assertYardFixturePhase(admin);
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url));
    const [posture] = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    await seedDatabase();
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("T-F02-WIRE-DB/default: a fábrica de produção liga o leitor de escopo e responde 200 a quem alcança", async () => {
    assert.equal((await call("yardA", "GET", "/price-tables")).status, 200);
    assert.equal((await call("yardA", "GET", `/price-tables/${seed.tables.x1}`)).status, 200);
  });

  test("T-F02-DB/list: pátio A vê a filial X e as gerais, nunca a filial Y nem outra organização", async () => {
    assert.deepEqual(await list("yardA"), { names: VISIBLE_TO_X, total: 3 });
    assert.deepEqual(await list("branchX"), { names: VISIBLE_TO_X, total: 3 });
    assert.deepEqual(await list("legacyX"), { names: VISIBLE_TO_X, total: 3 }, "filial legada do usuário vale como concessão");
    assert.deepEqual(await list("org"), { names: ["Diaria X", "Diaria Y", "Guincho X", "Guincho Y", "Guincho geral"], total: 5 });
  });

  test("T-F02-DB/get: filial Y, outra organização e id desconhecido dão o mesmo 404; X e geral dão 200", async () => {
    for (const user of ["yardA", "branchX", "legacyX"] as const) {
      assert.equal((await call(user, "GET", `/price-tables/${seed.tables.x1}`)).status, 200);
      assert.equal((await call(user, "GET", `/price-tables/${seed.tables.global}`)).status, 200);
      await assertUniformNotFound(user, "GET", seed.tables.y1);
      await assertUniformNotFound(user, "GET", seed.tables.other);
    }
    assert.equal((await call("org", "GET", `/price-tables/${seed.tables.y1}`)).status, 200);
    await assertUniformNotFound("org", "GET", seed.tables.other);
    assert.equal((await call("yardA", "GET", "/price-tables/nao-e-uuid")).status, 400);
  });

  test("T-F02-DB/no-grant: sem concessão a lista é vazia com total 0, com ou sem filtro, e o detalhe é 404", async () => {
    for (const query of ["", "?search=guincho", "?status=published", "?is_active=true", "?search=guincho&status=published&is_active=true&limit=1"]) {
      assert.deepEqual(await list("none", query), { names: [], total: 0 }, `consulta "${query}"`);
    }
    for (const target of [seed.tables.x1, seed.tables.y1, seed.tables.global]) {
      await assertUniformNotFound("none", "GET", target);
      await assertUniformNotFound("none", "PATCH", target, { name: "Sem concessão" });
    }
    await assertForbiddenWithoutWrite("none", "POST", "/price-tables", newTable(), "sem concessão cria geral");
  });

  test("T-F02-DB/filter-search: a busca corre dentro do recorte, em itens e total", async () => {
    assert.deepEqual(await list("yardA", "?search=guincho"), { names: ["Guincho X", "Guincho geral"], total: 2 });
    assert.deepEqual(await list("yardA", "?search=noturno"), { names: ["Guincho X"], total: 1 });
    assert.deepEqual(await list("yardA", `?search=${encodeURIComponent("Guincho Y")}`), { names: [], total: 0 });
  });

  test("T-F02-DB/filter-status: o status corre dentro do recorte, em itens e total", async () => {
    assert.deepEqual(await list("yardA", "?status=published"), { names: ["Guincho X", "Guincho geral"], total: 2 });
    assert.deepEqual(await list("yardA", "?status=draft"), { names: ["Diaria X"], total: 1 });
  });

  test("T-F02-DB/filter-is_active: o filtro de ativas, nos dois nomes do parâmetro, corre dentro do recorte", async () => {
    for (const name of ["is_active", "isActive"]) {
      assert.deepEqual(await list("yardA", `?${name}=false`), { names: ["Diaria X"], total: 1 });
      assert.deepEqual(await list("yardA", `?${name}=true`), { names: ["Guincho X", "Guincho geral"], total: 2 });
    }
  });

  test("T-F02-DB/filter-limit-offset: a paginação percorre só o recorte e o total não conta a filial Y", async () => {
    const walked: string[] = [];
    for (const offset of [0, 1, 2, 3]) {
      const page = await list("yardA", `?limit=1&offset=${offset}`);
      assert.equal(page.total, 3, `total na página ${offset}`);
      walked.push(...page.names);
    }
    assert.deepEqual(walked.sort(), VISIBLE_TO_X);
    const combined = await list("yardA", "?search=guincho&status=published&is_active=true&limit=1&offset=1");
    assert.equal(combined.total, 2);
    assert.equal(combined.names.length, 1);
    assert.notEqual(combined.names[0], "Guincho Y");
  });

  test("T-F02-DB/yard-without-branch: pátio sem filial lê só as gerais e não grava", async () => {
    assert.deepEqual(await list("yardNoBranch"), { names: ["Guincho geral"], total: 1 });
    await assertUniformNotFound("yardNoBranch", "GET", seed.tables.x1);
    await assertUniformNotFound("yardNoBranch", "PATCH", seed.tables.x1, { name: "Pátio sem filial" });
    await assertForbiddenWithoutWrite("yardNoBranch", "PATCH", `/price-tables/${seed.tables.global}`, { name: "Pátio sem filial" }, "geral");
    await assertForbiddenWithoutWrite("yardNoBranch", "POST", "/price-tables", newTable(), "criar geral");
  });

  test("T-F02-DB/branch-without-yard: filial sem pátio não ganha as gerais", async () => {
    assert.deepEqual(await list("branchEmpty"), { names: [], total: 0 });
    await assertUniformNotFound("branchEmpty", "GET", seed.tables.global);
  });

  test("T-F02-DB/global-403: filial X não cria nem edita tabela geral", async () => {
    for (const user of ["branchX", "legacyX"] as const) {
      await assertForbiddenWithoutWrite(user, "POST", "/price-tables", newTable(), `${user} cria geral`);
      await assertForbiddenWithoutWrite(user, "PATCH", `/price-tables/${seed.tables.global}`, { name: "Tomada" }, `${user} edita geral`);
    }
  });

  test("T-F02-DB/create: pátio A não cria em X, Y nem geral; filial X cria só em X; organização cria em todas", async () => {
    await assertForbiddenWithoutWrite("yardA", "POST", "/price-tables", newTable(seed.branchX), "pátio A em X");
    await assertForbiddenWithoutWrite("yardA", "POST", "/price-tables", newTable(seed.branchY), "pátio A em Y");
    await assertForbiddenWithoutWrite("yardA", "POST", "/price-tables", newTable(), "pátio A em geral");
    await assertForbiddenWithoutWrite("branchX", "POST", "/price-tables", newTable(seed.branchY), "filial X em Y");
    await assertForbiddenWithoutWrite("branchX", "POST", "/price-tables", newTable(randomUUID()), "filial X em filial inexistente");
    // Nome já usado por Y: a recusa de alcance vem antes e não vira 409.
    await assertForbiddenWithoutWrite("branchX", "POST", "/price-tables", { ...newTable(seed.branchY), name: "Guincho Y" }, "nome de Y");
    const own = await call("branchX", "POST", "/price-tables", newTable(seed.branchX));
    assert.equal(own.status, 201, JSON.stringify(own.body));
    assert.equal(own.body.data.branchId, seed.branchX);
    for (const branchId of [undefined, seed.branchY]) {
      const reply = await call("org", "POST", "/price-tables", newTable(branchId));
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
      assert.equal(reply.body.data.branchId, branchId ?? null);
    }
  });

  test("T-F02-DB/update: visível sem poder editar = 403; invisível = 404; nada é gravado na recusa", async () => {
    await assertForbiddenWithoutWrite("yardA", "PATCH", `/price-tables/${seed.tables.x1}`, { name: "Pátio A" }, "pátio A em X");
    await assertForbiddenWithoutWrite("yardA", "PATCH", `/price-tables/${seed.tables.x1}`, { status: "archived" }, "pátio A arquiva X");
    await assertForbiddenWithoutWrite("yardA", "PATCH", `/price-tables/${seed.tables.global}`, { is_active: false }, "pátio A em geral");
    for (const user of ["yardA", "branchX"] as const) {
      await assertUniformNotFound(user, "PATCH", seed.tables.y1, { name: "Alheia" });
      await assertUniformNotFound(user, "PATCH", seed.tables.y1, { status: "valor-invalido" });
      await assertUniformNotFound(user, "PATCH", seed.tables.other, { name: "Alheia" });
    }
    const own = await call("branchX", "PATCH", `/price-tables/${seed.tables.x2}`, { description: "Da filial X" });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.data.description, "Da filial X");
    const byOrg = await call("org", "PATCH", `/price-tables/${seed.tables.y2}`, { description: "Da organização" });
    assert.equal(byOrg.status, 200, JSON.stringify(byOrg.body));
  });

  test("T-F02-DB/update-branch: mudar de filial exige poder editar a atual e a nova", async () => {
    const path = `/price-tables/${seed.tables.x2}`;
    for (const key of ["branch_id", "branchId"]) {
      await assertForbiddenWithoutWrite("branchX", "PATCH", path, { [key]: seed.branchY }, `filial X leva a tabela para Y (${key})`);
      await assertForbiddenWithoutWrite("yardA", "PATCH", path, { [key]: seed.branchY }, `pátio A leva a tabela para Y (${key})`);
    }
    await assertUniformNotFound("branchX", "PATCH", seed.tables.y2, { branch_id: seed.branchX });
    await assertForbiddenWithoutWrite("branchX", "PATCH", `/price-tables/${seed.tables.global}`, { branch_id: seed.branchX }, "filial X toma a geral");
    const moved = await call("org", "PATCH", path, { branch_id: seed.branchY });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.data.branchId, seed.branchY);
    await assertUniformNotFound("branchX", "PATCH", seed.tables.x2, { name: "Já não é de X" });
    assert.equal((await call("org", "PATCH", path, { branch_id: seed.branchX })).status, 200);
  });

  test("T-F02-DB/stale-branch: a gravação só vale na filial em que o alcance foi conferido", async () => {
    const { RlsPrismaPriceTableRepository } = await import("../src/modules/price-tables/price-table-prisma.repository.js");
    const repository = new RlsPrismaPriceTableRepository(role!.client);
    const before = await snapshot();
    const stale = await repository.update({ tenantId: seed.tenant, priceTableId: seed.tables.y1, name: "Conferida em X" }, seed.branchX);
    assert.equal(stale, undefined);
    assert.equal(await repository.update({ tenantId: seed.tenant, priceTableId: seed.tables.y1, name: "Conferida geral" }, null), undefined);
    assert.deepEqual(await snapshot(), before);
  });

  test("T-F02-REG-DB: cobrança, tarifa e orçamento seguem lendo as tabelas da organização inteira, sem recorte", async () => {
    const { RlsPrismaPriceTableRepository } = await import("../src/modules/price-tables/price-table-prisma.repository.js");
    const repository = new RlsPrismaPriceTableRepository(role!.client);
    const now = new Date();
    const bucket = (branchId: string | null) => repository.findPublishedInBucket({ tenantId: seed.tenant, scope: null, vehicleCategory: null, branchId, from: now, to: now });
    assert.deepEqual((await bucket(seed.branchY)).map((table) => table.id), [seed.tables.y1]);
    assert.deepEqual((await bucket(null)).map((table) => table.id), [seed.tables.global]);
    const published = await repository.list({ tenantId: seed.tenant, status: "published", isActive: true, limit: 100, offset: 0 });
    assert.deepEqual(published.items.map((table) => table.id).sort(), [seed.tables.x1, seed.tables.y1, seed.tables.global].sort());
  });

  test("T-F02-NO-READER-DB: sem leitor de escopo as 4 portas respondem 503 e nada muda, nem para a organização", async () => {
    const [{ PriceTableService }, { RlsPrismaPriceTableRepository }] = await Promise.all([
      import("../src/modules/price-tables/price-table.service.js"),
      import("../src/modules/price-tables/price-table-prisma.repository.js"),
    ]);
    const service = new PriceTableService(new RlsPrismaPriceTableRepository(role!.client));
    const actor = { tenantId: seed.tenant, userId: seed.users.org, roles: ["tenant_admin" as const], permissions: [] };
    const unavailable = (error: unknown) => (error as { statusCode?: number }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable";
    const before = await snapshot();
    await assert.rejects(service.list(actor, {}), unavailable);
    await assert.rejects(service.get(actor, seed.tables.x1), unavailable);
    await assert.rejects(service.create(actor, newTable()), unavailable);
    await assert.rejects(service.update(actor, seed.tables.x1, { name: "Sem leitor" }), unavailable);
    assert.deepEqual(await snapshot(), before);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin.$disconnect();
  });

  if (!historicalYardFixture) {
    test("F3: preserva o cenário de pátio sem filial no prefixo histórico", async (t) => {
      t.diagnostic(await runHistoricalYardFixture(connectionString, import.meta.url));
    });
  }
}
