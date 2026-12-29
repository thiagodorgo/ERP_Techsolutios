// B-SEG-RECORTE-PATIO (F10a) — viatura (provider-vehicles) com recorte de FILIAL, no PostgreSQL real, sob papel
// efêmero NOSUPERUSER NOBYPASSRLS, pelo app inteiro (`createApp`) e pela fábrica default de produção.
// Regra do dono: quem só tem o pátio A da filial X VÊ as viaturas da filial X e as gerais (sem filial), mas NÃO edita;
// gravar em X exige a filial X; a geral, só a organização. Fora do alcance = 404 uniforme; visível sem poder editar = 403.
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
  test("T-F10a-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  type Json = Record<string, any>;
  type Reply = { readonly status: number; readonly body: Json };
  type User = "yardA" | "yardNoBranch" | "branchX" | "branchEmpty" | "legacyX" | "org" | "none" | "authorityOnly";
  type Vehicle = "vxA" | "vyB" | "legX" | "legY" | "global" | "other";

  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  const seed = {
    tenant: "", other: "",
    branchX: "", branchY: "",
    yardA: "", yardB: "", yardNoBranch: "",
    supplier: "", otherSupplier: "",
    users: {} as Record<User, string>, vehicles: {} as Record<Vehicle, string>,
  };

  const q = async <T>(sql: string, ...args: unknown[]) => (await admin.$queryRawUnsafe(sql, ...args)) as T[];
  const id = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(`${sql} RETURNING id::text`, ...args))[0]!.id;

  async function seedDatabase(): Promise<void> {
    const tag = randomUUID().slice(0, 8);
    seed.tenant = await id("INSERT INTO tenants (name,slug) VALUES ($1,$1)", `f10a-${tag}`);
    seed.other = await id("INSERT INTO tenants (name,slug) VALUES ($1,$1)", `f10a-other-${tag}`);
    const branch = (label: string) => id("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,$2,$3)", seed.tenant, `Filial ${label}`, `${label}${tag}`);
    seed.branchX = await branch("X");
    seed.branchY = await branch("Y");
    const branchEmpty = await branch("W");
    const yard = (name: string, branchId: string | null) => id("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$3,'Rua F10a')", seed.tenant, branchId, name);
    seed.yardA = await yard("Pátio A", seed.branchX);
    seed.yardB = await yard("Pátio B", seed.branchY);
    if (historicalYardFixture) {
      seed.yardNoBranch = await yard("Pátio sem filial", null);
      assert.deepEqual(await q("SELECT branch_id FROM yards WHERE id = $1::uuid", seed.yardNoBranch),
        [{ branch_id: null }], "a semente histórica grava pátio realmente sem filial");
    }

    // `legacyX` e `none` NÃO recebem user_role_assignment: sem ela, o administrador-sem-alcance normalmente vale como
    // organização (regra F6); aqui, para provar a FILIAL LEGADA e o SEM CONCESSÃO, `legacyX` fica com a herança de filial
    // e `none` com o vazio — nunca a organização inteira. A permissão da rota vem do x-role (catálogo), não desta tabela.
    const user = async (name: User, branchId: string | null = null) => {
      const userId = await id(
        "INSERT INTO users (tenant_id,branch_id,name,email,status) VALUES ($1::uuid,$2::uuid,$3,$4,'ACTIVE')",
        seed.tenant, branchId, name, `f10a-${name}-${tag}@example.test`,
      );
      seed.users[name] = userId;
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

    // Atores sem recorte de filial/pátio mas com o prestador visível por AUTORIDADE: o filtro de pátio continua deixando
    // a geral passar, então só o filtro impossível de filial fecha a lista — isola M-F10a-EMPTY-OR no no-grant.
    const authority = await id("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,$2,'FEDERAL')", seed.tenant, "Autoridade F10a");
    const authorityOnlyUser = await user("authorityOnly");
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,branch_id,yard_id,team_id,jurisdiction_profile_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'AUTHORITY',NULL,NULL,NULL,$3::uuid,$2::uuid,$2::uuid)", seed.tenant, authorityOnlyUser, authority);

    // Um prestador atende a filial X (link BRANCH) e os pátios A e "sem filial" (links YARD): visível aos atores do teste.
    seed.supplier = await id("INSERT INTO suppliers (tenant_id,name) VALUES ($1::uuid,$2)", seed.tenant, "Prestador dos pátios");
    const supplierScopes: Array<[string, string | null, string | null]> = [["BRANCH", seed.branchX, null], ["YARD", null, seed.yardA]];
    if (historicalYardFixture) supplierScopes.push(["YARD", null, seed.yardNoBranch]);
    for (const [type, br, yd] of supplierScopes) {
      await q("INSERT INTO supplier_access_scopes (tenant_id,supplier_id,scope_type,branch_id,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6::uuid,$6::uuid)", seed.tenant, seed.supplier, type, br, yd, orgUser);
    }
    await q("INSERT INTO supplier_access_scopes (tenant_id,supplier_id,scope_type,branch_id,yard_id,jurisdiction_profile_id,is_active,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'AUTHORITY',NULL,NULL,$3::uuid,true,$4::uuid,$4::uuid)", seed.tenant, seed.supplier, authority, orgUser);
    seed.otherSupplier = await id("INSERT INTO suppliers (tenant_id,name) VALUES ($1::uuid,$2)", seed.other, "Prestador alheio");

    const vehicle = (plate: string, branchId: string | null, yardId: string | null, supplierId: string, tenantId: string = seed.tenant) =>
      id("INSERT INTO provider_vehicles (tenant_id,supplier_id,branch_id,yard_id,plate,kind,is_active,authorized_until,plate_duplicate_exempt) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,'MUNK',true, now() + interval '30 days', false)", tenantId, supplierId, branchId, yardId, plate);
    seed.vehicles.vxA = await vehicle("F10AVX01", seed.branchX, seed.yardA, seed.supplier);
    seed.vehicles.vyB = await vehicle("F10AVY02", seed.branchY, seed.yardB, seed.supplier);
    seed.vehicles.legX = await vehicle("F10ALX03", seed.branchX, null, seed.supplier);
    seed.vehicles.legY = await vehicle("F10ALY04", seed.branchY, null, seed.supplier);
    seed.vehicles.global = await vehicle("F10AGL05", null, null, seed.supplier);
    seed.vehicles.other = await vehicle("F10AOT06", null, null, seed.otherSupplier, seed.other);
  }

  async function call(user: User, method: string, path: string, body?: Json): Promise<Reply> {
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { "x-tenant-id": seed.tenant, "x-user-id": seed.users[user], "x-role": "tenant_admin", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Json };
  }

  async function list(user: User, query = ""): Promise<{ readonly plates: string[]; readonly total: number }> {
    const reply = await call(user, "GET", `/provider-vehicles${query}`);
    assert.equal(reply.status, 200, `${user} ${query}: ${JSON.stringify(reply.body)}`);
    return { plates: (reply.body.items as Json[]).map((item) => item.plate as string).sort(), total: reply.body.pagination.total as number };
  }

  async function snapshot(): Promise<unknown> {
    const tenants = [seed.tenant, seed.other];
    return {
      vehicles: await q("SELECT to_jsonb(p) AS row FROM provider_vehicles p WHERE tenant_id = ANY($1::uuid[]) ORDER BY id", tenants),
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
    const denied = await call(user, method, `/provider-vehicles/${target}`, body);
    const unknown = await call(user, method, `/provider-vehicles/${randomUUID()}`, body);
    assert.equal(denied.status, 404, `${user} ${method}: ${JSON.stringify(denied.body)}`);
    assert.deepEqual(denied, unknown, `${user} ${method}: igual ao de id desconhecido`);
    assert.deepEqual(await snapshot(), before, `${user} ${method}: nada gravado`);
  }

  const newPlate = () => randomUUID().replaceAll("-", "").slice(0, 7).toUpperCase();
  const newVehicle = (yardId: string): Json => ({
    plate: newPlate(), kind: "MUNK", supplierId: seed.supplier, yardId, authorizedUntil: "2030-01-15",
  });
  const VISIBLE_TO_X = ["F10AGL05", "F10ALX03", "F10AVX01"]; // filial X (com e sem pátio) + geral (ordenado: a lista ordena)

  test("T-F10a-WIRE-DB setup: app real, fábrica default e papel sem bypass", async () => {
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
    test("T-F10a-DB/historical: lista as gerais pelo pátio sem filial", async () => {
      assert.deepEqual(await list("yardNoBranch"), { plates: ["F10AGL05"], total: 1 }, "pátio sem filial lê só as gerais");
    });
    test("T-F10a-DB/historical: detalhe fora do alcance mantém 404 uniforme", async () => {
      await assertUniformNotFound("yardNoBranch", "GET", seed.vehicles.legX);
    });
    test("T-F10a-DB/historical: pátio sem filial não cria viatura geral nem grava", async () => {
      await assertForbiddenWithoutWrite("yardNoBranch", "POST", "/provider-vehicles", newVehicle(seed.yardNoBranch), "pátio sem filial cria geral");
    });
  } else {
    test("T-F10a-DB: PostgreSQL no prefixo anterior ao fechamento F3", async (t) => {
      t.diagnostic(await runHistoricalYardFixture(connectionString, import.meta.url));
    });

    test("T-F10a-DB/default: a fábrica de produção responde 200 a quem alcança", async () => {
      assert.equal((await call("yardA", "GET", "/provider-vehicles")).status, 200);
      assert.equal((await call("yardA", "GET", `/provider-vehicles/${seed.vehicles.vxA}`)).status, 200);
    });

    test("T-F10a-DB/list: pátio A e filial X veem a filial X e as gerais, nunca a filial Y nem outra organização", async () => {
      assert.deepEqual(await list("yardA"), { plates: VISIBLE_TO_X, total: 3 });
      assert.deepEqual(await list("branchX"), { plates: VISIBLE_TO_X, total: 3 });
      assert.deepEqual(await list("legacyX"), { plates: VISIBLE_TO_X, total: 3 }, "filial legada do usuário vale como concessão");
      assert.deepEqual(await list("org"), { plates: ["F10AGL05", "F10ALX03", "F10ALY04", "F10AVX01", "F10AVY02"], total: 5 });
      assert.deepEqual(await list("none"), { plates: [], total: 0 });
      assert.deepEqual(await list("branchEmpty"), { plates: [], total: 0 }, "filial sem pátio (e sem prestador visível) vê nada");
    });

    test("T-F10a-DB/get: filial Y, outra organização e id desconhecido dão o mesmo 404; X e geral dão 200", async () => {
      for (const user of ["yardA", "branchX", "legacyX"] as const) {
        assert.equal((await call(user, "GET", `/provider-vehicles/${seed.vehicles.vxA}`)).status, 200);
        assert.equal((await call(user, "GET", `/provider-vehicles/${seed.vehicles.global}`)).status, 200);
        await assertUniformNotFound(user, "GET", seed.vehicles.vyB);
        await assertUniformNotFound(user, "GET", seed.vehicles.other);
      }
      assert.equal((await call("org", "GET", `/provider-vehicles/${seed.vehicles.vyB}`)).status, 200);
      await assertUniformNotFound("org", "GET", seed.vehicles.other);
    });

    test("T-F10a-DB/no-grant: sem concessão a lista é vazia e o detalhe/escrita são 404 uniformes", async () => {
      for (const query of ["", "?search=F10A", "?is_active=true", "?kind=MUNK", "?search=guincho&limit=1"]) {
        assert.deepEqual(await list("none", query), { plates: [], total: 0 }, `consulta "${query}"`);
      }
      // Sem recorte de filial/pátio o prestador ainda pode estar visível por AUTORIDADE: só o filtro impossível de
      // FILIAL fecha a lista (o pátio segue deixando a geral passar). É o que a M-F10a-EMPTY-OR derruba.
      assert.deepEqual(await list("authorityOnly"), { plates: [], total: 0 });
      assert.deepEqual(await list("authorityOnly", "?search=F10A"), { plates: [], total: 0 });
      await assertUniformNotFound("none", "GET", seed.vehicles.vxA);
      await assertUniformNotFound("none", "PATCH", seed.vehicles.vxA, { plate: newPlate() });
    });

    test("T-F10a-DB/filter-search: a busca corre dentro do recorte, em itens e total", async () => {
      assert.deepEqual(await list("yardA", "?search=F10AVX"), { plates: ["F10AVX01"], total: 1 });
      assert.deepEqual(await list("yardA", `?search=${encodeURIComponent("F10AVY")}`), { plates: [], total: 0 });
      assert.deepEqual(await list("yardA", "?kind=MUNK"), { plates: VISIBLE_TO_X, total: 3 });
    });

    test("T-F10a-DB/global-403: filial X e pátio A não editam viatura geral", async () => {
      for (const user of ["branchX", "legacyX", "yardA"] as const) {
        await assertForbiddenWithoutWrite(user, "PATCH", `/provider-vehicles/${seed.vehicles.global}`, { is_active: false }, `${user} edita geral`);
      }
    });

    test("T-F10a-DB/create: pátio A não cria; filial X cria na própria filial; organização cria em qualquer", async () => {
      await assertForbiddenWithoutWrite("yardA", "POST", "/provider-vehicles", newVehicle(seed.yardA), "pátio A cria");
      const own = await call("branchX", "POST", "/provider-vehicles", newVehicle(seed.yardA));
      assert.equal(own.status, 201, JSON.stringify(own.body));
      assert.equal(own.body.data.branchId, seed.branchX, "a filial vem do pátio A");
      const byOrg = await call("org", "POST", "/provider-vehicles", newVehicle(seed.yardB));
      assert.equal(byOrg.status, 201, JSON.stringify(byOrg.body));
      assert.equal(byOrg.body.data.branchId, seed.branchY, "organização cria na filial Y");
    });

    test("T-F10a-DB/update: visível sem poder editar = 403; invisível = 404; filial X edita a sua; organização edita Y", async () => {
      await assertForbiddenWithoutWrite("yardA", "PATCH", `/provider-vehicles/${seed.vehicles.vxA}`, { is_active: false }, "pátio A edita viatura do próprio pátio");
      await assertForbiddenWithoutWrite("yardA", "PATCH", `/provider-vehicles/${seed.vehicles.legX}`, { is_active: false }, "pátio A edita viatura legada da filial X");
      await assertUniformNotFound("yardA", "PATCH", seed.vehicles.vyB, { is_active: false });
      const ownBranch = await call("branchX", "PATCH", `/provider-vehicles/${seed.vehicles.vxA}`, { is_active: false });
      assert.equal(ownBranch.status, 200, JSON.stringify(ownBranch.body));
      const ownOrg = await call("org", "PATCH", `/provider-vehicles/${seed.vehicles.vyB}`, { is_active: false });
      assert.equal(ownOrg.status, 200, JSON.stringify(ownOrg.body));
    });

    test("T-F10a-NO-READER-DB: sem leitor de escopo as 4 portas respondem 503 e nada muda, nem para a organização", async () => {
      const [{ ProviderVehicleService }, { RlsPrismaProviderVehicleRepository }] = await Promise.all([
        import("../src/modules/provider-vehicles/provider-vehicle.service.js"),
        import("../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js"),
      ]);
      const service = new ProviderVehicleService(new RlsPrismaProviderVehicleRepository(role!.client));
      const actor = { tenantId: seed.tenant, userId: seed.users.org, roles: ["tenant_admin" as const], permissions: [] };
      const unavailable = (error: unknown) => (error as { statusCode?: number }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable";
      const before = await snapshot();
      await assert.rejects(service.list(actor, {}), unavailable);
      await assert.rejects(service.get(actor, seed.vehicles.vxA), unavailable);
      await assert.rejects(service.create(actor, newVehicle(seed.yardA)), unavailable);
      await assert.rejects(service.update(actor, seed.vehicles.vxA, { is_active: false }), unavailable);
      assert.deepEqual(await snapshot(), before);
    });
  }

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin.$disconnect();
  });
}