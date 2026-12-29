// B-SEG-RECORTE-PATIO (F10b) — guincheiro (tow-drivers) com recorte de FILIAL, no PostgreSQL real, sob papel efêmero
// NOSUPERUSER NOBYPASSRLS, pelo app inteiro (`createApp`) e pela fábrica default de produção.
// Regra do dono: quem só tem o pátio A da filial X VÊ os guincheiros da filial X e os gerais (sem filial), mas NÃO edita;
// gravar em X exige a filial X; a geral, só a organização. `from-user` nasce sem filial: só ORGANIZATION cria por ela.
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
  test("T-F10b-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  type Json = Record<string, any>;
  type Reply = { readonly status: number; readonly body: Json };
  type User = "yardA" | "yardNoBranch" | "branchX" | "branchEmpty" | "legacyX" | "org" | "none";
  type Driver = "xA1" | "yA1" | "gA1" | "yB1" | "nul1" | "other" | "w1";

  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  const seed = {
    tenant: "", other: "",
    branchX: "", branchY: "",
    yardA: "", yardB: "", yardNoBranch: "",
    supplier: "", otherSupplier: "", linkedUser: "",
    users: {} as Record<User, string>, drivers: {} as Record<Driver, string>,
  };

  const q = async <T>(sql: string, ...args: unknown[]) => (await admin.$queryRawUnsafe(sql, ...args)) as T[];
  const id = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(`${sql} RETURNING id::text`, ...args))[0]!.id;

  async function seedDatabase(): Promise<void> {
    const tag = randomUUID().slice(0, 8);
    seed.tenant = await id("INSERT INTO tenants (name,slug) VALUES ($1,$1)", `f10b-${tag}`);
    seed.other = await id("INSERT INTO tenants (name,slug) VALUES ($1,$1)", `f10b-other-${tag}`);
    const branch = (label: string) => id("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,$2,$3)", seed.tenant, `Filial ${label}`, `${label}${tag}`);
    seed.branchX = await branch("X");
    seed.branchY = await branch("Y");
    const branchEmpty = await branch("W");
    const yard = (name: string, branchId: string | null) => id("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$3,'Rua F10b')", seed.tenant, branchId, name);
    seed.yardA = await yard("Pátio A", seed.branchX);
    seed.yardB = await yard("Pátio B", seed.branchY);
    if (historicalYardFixture) {
      seed.yardNoBranch = await yard("Pátio sem filial", null);
      assert.deepEqual(await q("SELECT branch_id FROM yards WHERE id = $1::uuid", seed.yardNoBranch),
        [{ branch_id: null }], "a semente histórica grava pátio realmente sem filial");
    }

    // `legacyX` e `none` sem user_role_assignment (a herança de filial e o vazio, não a organização inteira — regra F6).
    const user = async (name: User | "linked", branchId: string | null = null) => {
      const userId = await id(
        "INSERT INTO users (tenant_id,branch_id,name,email,status) VALUES ($1::uuid,$2::uuid,$3,$4,'active')",
        seed.tenant, branchId, name, `f10b-${name}-${tag}@example.test`,
      );
      if (name !== "linked") seed.users[name] = userId;
      return userId;
    };
    const grant = (userId: string, type: string, branchId: string | null, yardId: string | null) =>
      q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,branch_id,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$2::uuid,$2::uuid)", seed.tenant, userId, type, branchId, yardId);
    const yardAUser = await user("yardA");
    const branchXUser = await user("branchX");
    const branchEmptyUser = await user("branchEmpty");
    const orgUser = await user("org");
    await grant(yardAUser, "YARD", null, seed.yardA);
    if (historicalYardFixture) await grant(await user("yardNoBranch"), "YARD", null, seed.yardNoBranch);
    await grant(branchXUser, "BRANCH", seed.branchX, null);
    await grant(branchEmptyUser, "BRANCH", branchEmpty, null);
    await grant(orgUser, "ORGANIZATION", null, null);
    await user("legacyX", seed.branchX);
    await user("none");
    seed.linkedUser = await user("linked");

    seed.supplier = await id("INSERT INTO suppliers (tenant_id,name) VALUES ($1::uuid,$2)", seed.tenant, "Prestador dos pátios");
    // A filial W (sem pátio) também enxerga o prestador: é o único ator cujo filtro de pátio fica VAZIO com a filial
    // legível não vazia — isola o filtro impossível de pátio para a mutação M-F10b-EMPTY-OR.
    const supplierScopes: Array<[string, string | null, string | null]> = [["BRANCH", seed.branchX, null], ["BRANCH", branchEmpty, null], ["YARD", null, seed.yardA]];
    if (historicalYardFixture) supplierScopes.push(["YARD", null, seed.yardNoBranch]);
    for (const [type, br, yd] of supplierScopes) {
      await q("INSERT INTO supplier_access_scopes (tenant_id,supplier_id,scope_type,branch_id,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6::uuid,$6::uuid)", seed.tenant, seed.supplier, type, br, yd, orgUser);
    }
    seed.otherSupplier = await id("INSERT INTO suppliers (tenant_id,name) VALUES ($1::uuid,$2)", seed.other, "Prestador alheio");

    // B-SEG-RECORTE-PATIO F10b: o pátio da lotação decide a visibilidade por pátio, e a filial decide o recorte. O
    // discriminador é `yA1` (pátio A, filial Y): visível pelo pátio, invisível pela filial — só pode ser a filial a esconder.
    const driver = (name: string, branchId: string | null, yardId: string | null, supplierId: string, tenantId: string = seed.tenant) =>
      id("INSERT INTO tow_drivers (tenant_id,supplier_id,branch_id,yard_id,full_name,is_active) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,true)", tenantId, supplierId, branchId, yardId, name);
    seed.drivers.xA1 = await driver("Condutor XA", seed.branchX, seed.yardA, seed.supplier);
    seed.drivers.yA1 = await driver("Condutor YA", seed.branchY, seed.yardA, seed.supplier);
    seed.drivers.gA1 = await driver("Condutor GA", null, seed.yardA, seed.supplier);
    seed.drivers.yB1 = await driver("Condutor YB", seed.branchY, seed.yardB, seed.supplier);
    if (historicalYardFixture) await driver("Condutor NB", null, seed.yardNoBranch, seed.supplier);
    seed.drivers.nul1 = await driver("Condutor NULL", null, null, seed.supplier);
    seed.drivers.w1 = await driver("Condutor W", branchEmpty, null, seed.supplier);
    seed.drivers.other = await driver("Condutor de outra", null, null, seed.otherSupplier, seed.other);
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
    const reply = await call(user, "GET", `/tow-drivers${query}`);
    assert.equal(reply.status, 200, `${user} ${query}: ${JSON.stringify(reply.body)}`);
    return { names: (reply.body.items as Json[]).map((item) => item.fullName as string).sort(), total: reply.body.pagination.total as number };
  }

  async function snapshot(): Promise<unknown> {
    const tenants = [seed.tenant, seed.other];
    return {
      drivers: await q("SELECT to_jsonb(p) AS row FROM tow_drivers p WHERE tenant_id = ANY($1::uuid[]) ORDER BY id", tenants),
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
    const denied = await call(user, method, `/tow-drivers/${target}`, body);
    const unknown = await call(user, method, `/tow-drivers/${randomUUID()}`, body);
    assert.equal(denied.status, 404, `${user} ${method}: ${JSON.stringify(denied.body)}`);
    assert.deepEqual(denied, unknown, `${user} ${method}: igual ao de id desconhecido`);
    assert.deepEqual(await snapshot(), before, `${user} ${method}: nada gravado`);
  }

  const newDriver = (yardId: string, branchId?: string): Json => ({
    fullName: `Novo ${randomUUID().slice(0, 8)}`, supplierId: seed.supplier, yardId, ...(branchId ? { branchId } : {}),
  });
  const VISIBLE_TO_X = ["Condutor GA", "Condutor XA"]; // filial X (XA) + geral (GA); YA fica fora pela filial Y

  test("T-F10b-WIRE-DB setup: app real, fábrica default e papel sem bypass", async () => {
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

  if (historicalYardFixture) {
    test("T-F10b-DB/historical: a lista da organização inclui o condutor do pátio sem filial", async () => {
      assert.deepEqual(await list("org"), { names: ["Condutor GA", "Condutor NB", "Condutor NULL", "Condutor W", "Condutor XA", "Condutor YA", "Condutor YB"], total: 7 });
    });
    test("T-F10b-DB/historical: lista as gerais pelo pátio sem filial", async () => {
      assert.deepEqual(await list("yardNoBranch"), { names: ["Condutor NB"], total: 1 }, "pátio sem filial lê a geral do próprio pátio");
    });
    test("T-F10b-DB/historical: detalhe fora do alcance mantém 404 uniforme", async () => {
      await assertUniformNotFound("yardNoBranch", "GET", seed.drivers.xA1);
    });
  } else {
    test("T-F10b-DB: PostgreSQL no prefixo anterior ao fechamento F3", async (t) => {
      t.diagnostic(await runHistoricalYardFixture(connectionString, import.meta.url));
    });

    test("T-F10b-DB/default: a fábrica de produção responde 200 a quem alcança", async () => {
      assert.equal((await call("yardA", "GET", "/tow-drivers")).status, 200);
      assert.equal((await call("yardA", "GET", `/tow-drivers/${seed.drivers.xA1}`)).status, 200);
    });

    test("T-F10b-DB/list: pátio A e filial X veem a filial X e as gerais; YA (pátio A, filial Y) some só pela filial", async () => {
      assert.deepEqual(await list("yardA"), { names: VISIBLE_TO_X, total: 2 });
      assert.deepEqual(await list("branchX"), { names: VISIBLE_TO_X, total: 2 });
      assert.deepEqual(await list("legacyX"), { names: VISIBLE_TO_X, total: 2 }, "filial legada do usuário vale como concessão");
      assert.deepEqual(await list("org"), { names: ["Condutor GA", "Condutor NULL", "Condutor W", "Condutor XA", "Condutor YA", "Condutor YB"], total: 6 });
      assert.deepEqual(await list("none"), { names: [], total: 0 });
      assert.deepEqual(await list("branchEmpty"), { names: [], total: 0 }, "filial W sem pátio e com prestador visível fecha pelo pátio vazio");
    });

    test("T-F10b-DB/get: filial Y (mesmo pátio A), outra organização e id desconhecido dão o mesmo 404", async () => {
      for (const user of ["yardA", "branchX", "legacyX"] as const) {
        assert.equal((await call(user, "GET", `/tow-drivers/${seed.drivers.xA1}`)).status, 200, `${user} vê XA`);
        assert.equal((await call(user, "GET", `/tow-drivers/${seed.drivers.gA1}`)).status, 200, `${user} vê a geral`);
        await assertUniformNotFound(user, "GET", seed.drivers.yA1);
        await assertUniformNotFound(user, "GET", seed.drivers.other);
      }
      assert.equal((await call("org", "GET", `/tow-drivers/${seed.drivers.yA1}`)).status, 200);
      await assertUniformNotFound("org", "GET", seed.drivers.other);
    });

    test("T-F10b-DB/no-grant: sem concessão a lista é vazia e o detalhe/escrita são 404 uniformes", async () => {
      for (const query of ["", "?search=Condutor", `?search=${encodeURIComponent("YA")}`, "?is_active=true", "?limit=1"]) {
        assert.deepEqual(await list("none", query), { names: [], total: 0 }, `consulta "${query}"`);
      }
      await assertUniformNotFound("none", "GET", seed.drivers.xA1);
      await assertUniformNotFound("none", "PATCH", seed.drivers.xA1, { fullName: "Sem concessão" });
    });

    test("T-F10b-DB/filter-search: a busca corre dentro do recorte, em itens e total", async () => {
      assert.deepEqual(await list("yardA", "?search=Condutor"), { names: VISIBLE_TO_X, total: 2 });
      assert.deepEqual(await list("yardA", `?search=${encodeURIComponent("YA")}`), { names: [], total: 0 }, "YA existe mas está fora do recorte");
      assert.deepEqual(await list("org", `?search=${encodeURIComponent("Condutor Y")}`), { names: ["Condutor YA", "Condutor YB"], total: 2 });
    });

    test("T-F10b-DB/create: pátio A não cria; filial X cria na própria filial; filial X não cria geral; organização cria", async () => {
      await assertForbiddenWithoutWrite("yardA", "POST", "/tow-drivers", newDriver(seed.yardA, seed.branchX), "pátio A cria na filial X");
      await assertForbiddenWithoutWrite("yardA", "POST", "/tow-drivers", newDriver(seed.yardA), "pátio A cria sem filial");
      await assertForbiddenWithoutWrite("branchX", "POST", "/tow-drivers", newDriver(seed.yardA), "filial X cria geral");
      const own = await call("branchX", "POST", "/tow-drivers", newDriver(seed.yardA, seed.branchX));
      assert.equal(own.status, 201, JSON.stringify(own.body));
      assert.equal(own.body.data.branchId, seed.branchX);
      const byOrg = await call("org", "POST", "/tow-drivers", newDriver(seed.yardB, seed.branchY));
      assert.equal(byOrg.status, 201, JSON.stringify(byOrg.body));
      assert.equal(byOrg.body.data.branchId, seed.branchY);
    });

    test("T-F10b-DB/global-403: filial X e pátio A não editam guincheiro geral (sem filial)", async () => {
      await assertForbiddenWithoutWrite("branchX", "PATCH", `/tow-drivers/${seed.drivers.gA1}`, { fullName: "Tomada" }, "filial X edita geral");
      await assertForbiddenWithoutWrite("yardA", "PATCH", `/tow-drivers/${seed.drivers.gA1}`, { fullName: "Tomada" }, "pátio A edita geral");
    });

    test("T-F10b-DB/update: visível sem poder editar = 403; invisível = 404; filial X edita a sua; organização edita Y", async () => {
      await assertForbiddenWithoutWrite("yardA", "PATCH", `/tow-drivers/${seed.drivers.xA1}`, { fullName: "Outro" }, "pátio A edita o da filial X");
      await assertUniformNotFound("yardA", "PATCH", seed.drivers.yA1, { fullName: "Alheia" });
      const ownBranch = await call("branchX", "PATCH", `/tow-drivers/${seed.drivers.xA1}`, { fullName: "Da filial X" });
      assert.equal(ownBranch.status, 200, JSON.stringify(ownBranch.body));
      const ownOrg = await call("org", "PATCH", `/tow-drivers/${seed.drivers.yB1}`, { fullName: "Da organização" });
      assert.equal(ownOrg.status, 200, JSON.stringify(ownOrg.body));
    });

    test("T-F10b-DB/from-user: só ORGANIZATION cria por esta rota; a linha nasce sem filial", async () => {
      const body = { userId: seed.linkedUser, fullName: "Vinculado", supplierId: seed.supplier, yardId: seed.yardA };
      await assertForbiddenWithoutWrite("yardA", "POST", "/tow-drivers/from-user", body, "pátio A vincula usuário");
      await assertForbiddenWithoutWrite("branchX", "POST", "/tow-drivers/from-user", body, "filial X vincula usuário");
      const byOrg = await call("org", "POST", "/tow-drivers/from-user", body);
      assert.equal(byOrg.status, 201, JSON.stringify(byOrg.body));
      assert.equal(byOrg.body.data.branchId, null, "from-user nasce sem filial");
      assert.equal(byOrg.body.data.userId, seed.linkedUser);
    });

    test("T-F10b-NO-READER-DB: sem leitor de escopo as 5 portas respondem 503 e nada muda, nem para a organização", async () => {
      const [{ TowDriverService }, { RlsPrismaTowDriverRepository }] = await Promise.all([
        import("../src/modules/tow-drivers/tow-driver.service.js"),
        import("../src/modules/tow-drivers/tow-driver-prisma.repository.js"),
      ]);
      const service = new TowDriverService(new RlsPrismaTowDriverRepository(role!.client));
      const actor = { tenantId: seed.tenant, userId: seed.users.org, roles: ["tenant_admin" as const], permissions: [] };
      const unavailable = (error: unknown) => (error as { statusCode?: number }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable";
      const before = await snapshot();
      await assert.rejects(service.list(actor, {}), unavailable);
      await assert.rejects(service.get(actor, seed.drivers.xA1), unavailable);
      await assert.rejects(service.create(actor, newDriver(seed.yardA, seed.branchX)), unavailable);
      await assert.rejects(service.update(actor, seed.drivers.xA1, { fullName: "Sem leitor" }), unavailable);
      await assert.rejects(service.linkUserToDriver(actor, { userId: seed.linkedUser, fullName: "Vinculado", supplierId: seed.supplier, yardId: seed.yardA }), unavailable);
      assert.deepEqual(await snapshot(), before);
    });
  }

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin.$disconnect();
  });
}