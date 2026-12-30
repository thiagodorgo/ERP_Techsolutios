// B-FECHA-CADASTROS-USUARIO · F1 — departamento (equipe administrativa) nunca vira escopo de acesso, no PostgreSQL 16
// REAL, pelo app real (createApp no modo prisma) sobre o papel efêmero NOSUPERUSER NOBYPASSRLS, com token JWT.
//
//   T-01 · CA-01: PUT de escopo TEAM com departamento → 422, e o escopo vigente do usuário fica igual.
//   T-02 · CA-02: PATCH que vira departamento uma equipe em escopo → 409, tipo inalterado.
//   T-03 · CA-03: equipe de outra organização responde como UUID inexistente (guarda de regressão).
//   T-08 · CA-08: os dois pedidos ao mesmo tempo. Cada sentido é forçado por uma transação aberta e pela espera medida
//          no grafo de bloqueio do Postgres (nunca por relógio), mais 20 rodadas dos dois pedidos reais juntos.
//
// Mutação M-03 (tirar `tenant_id` da trava do escopo): sob o papel sem bypass o T-03 segue verde, porque a RLS é a
// segunda barreira. O vermelho sai com o MESMO teste no superusuário do arnês: `B_FECHA_CADUSU_DB_PAPEL=superusuario`.
// Essa variável só existe para a prova da mutação; o padrão (e o CI) é o papel efêmero, e a postura é afirmada.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission, type PermissionRow } from "./helpers/db-permissions.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  waitForOwnBlockedOrSettled,
  withApplicationName,
} from "./helpers/pg-barrier.js";

const databaseUrl = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
const papelSuperusuario = process.env.B_FECHA_CADUSU_DB_PAPEL === "superusuario";
const applicationName = buildApplicationName("b-fecha-cadusu-scope");
const PERMISSIONS = ["teams:read", "teams:update", "users.manage"];
const ROUNDS = 20;

type Reply = { readonly status: number; readonly body: string };

if (!databaseUrl) {
  test("B-FECHA-CADASTROS-USUARIO · F1 no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  const connection = withApplicationName(databaseUrl, applicationName);
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const seed = {} as { tenantA: string; tenantB: string; actorA: string; actorB: string; alvo: string; tokenA: string };

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await admin?.$disconnect();
  });

  const call = async (method: string, pathName: string, body?: Record<string, unknown>): Promise<Reply> => {
    const response = await fetch(`${baseUrl}/api/v1${pathName}`, {
      method,
      headers: { authorization: `Bearer ${seed.tokenA}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.text() };
  };
  const putScope = async (...teamIds: string[]) => {
    const path = `/users/${seed.alvo}/access-scope`;
    const read = await call("GET", path);
    assert.equal(read.status, 200, read.body);
    return call("PUT", path, {
      expected_scopes: JSON.parse(read.body).data.scopes,
      scopes: teamIds.map((id) => ({ scope_type: "TEAM", resource_id: id })),
    });
  };
  const patchTeam = (teamId: string, body: Record<string, unknown> = { type: "administrative" }) => call("PATCH", `/teams/${teamId}`, body);
  const errorOf = (reply: Reply) => {
    const { code, reason } = (JSON.parse(reply.body) as { error?: { code?: string; reason?: string } }).error ?? {};
    return { status: reply.status, code, reason };
  };
  const newTeam = async (tenantId: string, type: "operational" | "administrative"): Promise<string> =>
    (await admin.team.create({ data: { tenant_id: tenantId, name: `Equipe ${randomUUID()}`, type } })).id;
  const typeOf = async (teamId: string): Promise<string> => (await admin.team.findUnique({ where: { id: teamId } })).type;
  // Linhas inteiras (id e carimbos): "igual" significa que nada foi apagado e regravado.
  const scopeRows = async (): Promise<string> =>
    JSON.stringify(await admin.userAccessScope.findMany({ where: { tenant_id: seed.tenantA, user_id: seed.alvo }, orderBy: { id: "asc" } }));
  const totals = async () => {
    const [row] = (await admin.$queryRaw`
      SELECT (SELECT count(*)::int FROM user_access_scopes WHERE tenant_id = ${seed.tenantA}::uuid) AS "escoposA",
             (SELECT count(*)::int FROM user_access_scopes WHERE tenant_id = ${seed.tenantB}::uuid) AS "escoposB",
             (SELECT count(*)::int FROM teams WHERE tenant_id = ${seed.tenantB}::uuid) AS "equipesB"
    `) as Array<{ escoposA: number; escoposB: number; equipesB: number }>;
    return row!;
  };
  const departmentsInScope = async (): Promise<number> => {
    const [row] = (await admin.$queryRaw`
      SELECT count(*)::int AS n FROM user_access_scopes s JOIN teams t ON t.tenant_id = s.tenant_id AND t.id = s.team_id
       WHERE t.type = 'administrative' AND s.tenant_id IN (${seed.tenantA}::uuid, ${seed.tenantB}::uuid)
    `) as Array<{ n: number }>;
    return row!.n;
  };

  // Quem chega primeiro: SQL próprio numa transação aberta, que informa o pid e só confirma quando liberado.
  const holdFirst = async (work: (tx: any) => Promise<unknown>) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let ready!: (pid: number) => void;
    const started = new Promise<number>((resolve) => { ready = resolve; });
    const done = captureSettled(admin.$transaction(async (tx: any) => {
      const [{ pid }] = (await tx.$queryRaw`SELECT pg_backend_pid()::int AS pid`) as Array<{ pid: number }>;
      await work(tx);
      ready(pid);
      await gate;
    }, { maxWait: 20_000, timeout: 20_000 }));
    const first = await Promise.race([started, done]);
    if (typeof first !== "number") assert.fail(`a transação que segura não abriu: ${JSON.stringify(first)}`);
    return { pid: first, release, done };
  };
  const secondBehind = async (first: Awaited<ReturnType<typeof holdFirst>>, request: () => Promise<Reply>, label: string) => {
    const pending = request();
    let barrier: string;
    try {
      barrier = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: first.pid, loser: pending, label });
    } finally {
      first.release();
    }
    assert.equal((await first.done).status, "fulfilled", `${label}: a transação que segurava confirmou`);
    return { barrier, reply: await pending };
  };

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, organizações A e B", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connection);
    role = await createEphemeralRole(admin, connection, createPrismaClient);
    const runtime: any = papelSuperusuario ? admin : role.client;
    await assertApplicationNamePropagated(runtime, applicationName);
    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    if (papelSuperusuario) {
      assert.equal(posture!.rolsuper, true, "variante da prova M-03: o app roda com o superusuário do arnês");
    } else {
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");
    }

    (globalThis as { prisma?: unknown }).prisma = runtime;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }, teams, scopes] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/teams/index.js"),
      import("../src/modules/core-saas/services/user-access-scope.service.js"),
    ]);
    teams.resetTeamRuntimeForTests();
    scopes.resetUserAccessScopeRuntimeForTests();
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    seed.tenantA = randomUUID();
    seed.tenantB = randomUUID();
    await admin.tenant.create({ data: { id: seed.tenantA, name: `Cadusu A ${tag}`, slug: `cadusu-a-${tag}`, modules: ["master_data"] } });
    await admin.tenant.create({ data: { id: seed.tenantB, name: `Cadusu B ${tag}`, slug: `cadusu-b-${tag}`, modules: ["master_data"] } });
    // O job `backend` do CI não semeia o catálogo: a suíte garante as próprias chaves, sem alterar linha existente.
    const permissionRows: PermissionRow[] = [];
    for (const key of PERMISSIONS) permissionRows.push(await ensurePermission(admin, key));

    // Autorização persistida real: papel da organização, concessões individuais das 3 chaves e escopo de organização.
    const newActor = async (tenantId: string, label: string) => {
      const email = `cadusu-${label}-${tag}@example.test`;
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Ator ${label}`, email } });
      const [{ id: roleId }] = (await admin.$queryRaw`
        INSERT INTO roles (tenant_id, key, name, scope) VALUES (${tenantId}::uuid, 'manager', 'Gestor', 'tenant') RETURNING id
      `) as Array<{ id: string }>;
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: roleId } });
      for (const permission of permissionRows) {
        await admin.$executeRaw`
          INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
          VALUES (${tenantId}::uuid, ${user.id}::uuid, ${permission.id}::uuid, 'allow', now() - interval '1 hour', now() + interval '1 day',
                  'Concessão do teste B-FECHA-CADASTROS-USUARIO', ${user.id}::uuid, ${user.id}::uuid)
        `;
      }
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
      return { id: user.id as string, token: await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: ["manager"] }) };
    };
    const a = await newActor(seed.tenantA, "a");
    seed.actorA = a.id;
    seed.tokenA = a.token;
    seed.actorB = (await newActor(seed.tenantB, "b")).id;
    seed.alvo = (await admin.user.create({ data: { tenant_id: seed.tenantA, name: "Usuário alvo", email: `cadusu-alvo-${tag}@example.test` } })).id;
  });

  test("T-01 · CA-01: escopo TEAM com departamento dá 422 e não apaga o escopo de hoje", async () => {
    const operacional = await newTeam(seed.tenantA, "operational");
    const outraOperacional = await newTeam(seed.tenantA, "operational");
    const departamento = await newTeam(seed.tenantA, "administrative");
    assert.equal((await putScope(operacional)).status, 200, "equipe operacional segue aceita");
    const before = await scopeRows();
    assert.equal((JSON.parse(before) as unknown[]).length, 1);

    for (const ids of [[departamento], [outraOperacional, departamento]]) {
      const recusado = await putScope(...ids);
      assert.deepEqual(errorOf(recusado), { status: 422, code: "USER_ACCESS_SCOPE_INVALID", reason: "team_scope_administrative" }, recusado.body);
      assert.equal(await scopeRows(), before, "o escopo vigente fica igual depois do 422");
    }
    assert.equal(await departmentsInScope(), 0);

    assert.equal((await putScope(operacional, outraOperacional)).status, 200, "duas equipes operacionais seguem aceitas");
  });

  test("T-02 · CA-02: equipe em escopo não vira departamento", async () => {
    const emEscopo = await newTeam(seed.tenantA, "operational");
    assert.equal((await putScope(emEscopo)).status, 200);
    const recusado = await patchTeam(emEscopo, { type: "administrative", name: "Renomeada na recusa" });
    assert.deepEqual(errorOf(recusado), { status: 409, code: "TEAM_CONFLICT", reason: "team_in_access_scope" }, recusado.body);
    const depois = await admin.team.findUnique({ where: { id: emEscopo } });
    assert.equal(depois.type, "operational", "o tipo não mudou");
    assert.notEqual(depois.name, "Renomeada na recusa", "nenhum outro campo foi gravado");
    assert.equal((await patchTeam(emEscopo, { status: "active" })).status, 200, "edição que não muda o tipo segue igual");

    const semEscopo = await newTeam(seed.tenantA, "operational");
    assert.equal((await patchTeam(semEscopo)).status, 200, "sem escopo, a equipe vira departamento");
    assert.equal(await typeOf(semEscopo), "administrative");
    assert.equal(await departmentsInScope(), 0);
  });

  test("T-03 · CA-03: equipe de outra organização responde como UUID inexistente", async (t) => {
    const vigente = await newTeam(seed.tenantA, "operational");
    assert.equal((await putScope(vigente)).status, 200);
    const administrativaB = await newTeam(seed.tenantB, "administrative");
    const operacionalB = await newTeam(seed.tenantB, "operational");
    const before = { linhas: await scopeRows(), totais: await totals() };

    const desconhecida = await putScope(randomUUID());
    t.diagnostic(`resposta do UUID inexistente: ${desconhecida.status} ${desconhecida.body}`);
    assert.ok(desconhecida.status >= 400, `o UUID inexistente é recusado: ${desconhecida.status}`);
    assert.deepEqual(await putScope(administrativaB), desconhecida, "departamento de B = UUID inexistente");
    assert.deepEqual(await putScope(operacionalB), desconhecida, "equipe operacional de B = UUID inexistente");

    const patchDesconhecida = await patchTeam(randomUUID());
    assert.equal(patchDesconhecida.status, 404);
    assert.deepEqual(await patchTeam(operacionalB), patchDesconhecida, "PATCH na equipe de B = equipe inexistente");
    assert.equal(await typeOf(operacionalB), "operational");
    assert.deepEqual({ linhas: await scopeRows(), totais: await totals() }, before, "nenhuma linha nova nem apagada em A e em B");
  });

  test("T-08 · CA-08: escopo e troca de tipo ao mesmo tempo nunca deixam departamento em escopo", { timeout: 180_000 }, async (t) => {
    await t.test("(a) a troca de tipo chega primeiro: o PUT real espera e dá 422", async (s) => {
      const vigente = await newTeam(seed.tenantA, "operational");
      const equipe = await newTeam(seed.tenantA, "operational");
      assert.equal((await putScope(vigente)).status, 200);
      const before = await scopeRows();
      const first = await holdFirst(async (tx) => {
        await tx.$queryRaw`SELECT id FROM teams WHERE id = ${equipe}::uuid FOR UPDATE`;
        await tx.$executeRaw`UPDATE teams SET type = 'administrative' WHERE id = ${equipe}::uuid`;
      });
      const { barrier, reply } = await secondBehind(first, () => putScope(equipe), "PUT atrás da troca de tipo");
      s.diagnostic(`barreira=${barrier} | PUT=${reply.status}`);
      assert.equal(await departmentsInScope(), 0, "nenhum departamento em escopo");
      assert.deepEqual(errorOf(reply), { status: 422, code: "USER_ACCESS_SCOPE_INVALID", reason: "team_scope_administrative" }, reply.body);
      assert.equal(await scopeRows(), before, "o escopo anterior fica igual");
      assert.match(barrier, /^bloqueado/, "o PUT esperou a troca de tipo");
    });

    await t.test("(b) o escopo chega primeiro: o PATCH real espera e dá 409", async (s) => {
      const equipe = await newTeam(seed.tenantA, "operational");
      // Só a chave estrangeira toca a equipe aqui; ninguém trava a linha dela à mão.
      const first = await holdFirst((tx) =>
        tx.userAccessScope.create({ data: { tenant_id: seed.tenantA, user_id: seed.alvo, scope_type: "TEAM", team_id: equipe, created_by: seed.actorA, updated_by: seed.actorA } }));
      const { barrier, reply } = await secondBehind(first, () => patchTeam(equipe), "PATCH atrás do escopo");
      s.diagnostic(`barreira=${barrier} | PATCH=${reply.status}`);
      assert.equal(await departmentsInScope(), 0, "nenhum departamento em escopo");
      assert.deepEqual(errorOf(reply), { status: 409, code: "TEAM_CONFLICT", reason: "team_in_access_scope" }, reply.body);
      assert.equal(await typeOf(equipe), "operational");
      assert.match(barrier, /^bloqueado/, "o PATCH esperou o escopo");
    });

    await t.test(`(c) ${ROUNDS} rodadas dos dois pedidos reais juntos`, async (s) => {
      const pares: Record<string, number> = {};
      for (let round = 0; round < ROUNDS; round += 1) {
        const equipe = await newTeam(seed.tenantA, "operational");
        let put: Promise<Reply>;
        let patch: Promise<Reply>;
        if (round % 2 === 0) {
          put = putScope(equipe);
          patch = patchTeam(equipe);
        } else {
          patch = patchTeam(equipe);
          put = putScope(equipe);
        }
        const [escopo, tipo] = await Promise.all([put, patch]);
        const par = `${escopo.status},${tipo.status}`;
        pares[par] = (pares[par] ?? 0) + 1;
        // O invariante vem antes do par: também se mede na rodada em que um dos pedidos cair por outro motivo.
        assert.equal(await departmentsInScope(), 0, `rodada ${round}: departamento em escopo`);
        assert.ok(par === "422,200" || par === "200,409", `rodada ${round}: par (PUT, PATCH) = ${par} | ${escopo.body} | ${tipo.body}`);
      }
      s.diagnostic(`pares (PUT,PATCH) = ${JSON.stringify(pares)}`);
    });
  });

  test("teardown: as organizações semeadas são apagadas no fim, com resíduo SQL zero", async () => {
    const orgs = [seed.tenantA, seed.tenantB];
    const where = { tenant_id: { in: orgs } };
    const residue = async (): Promise<number> => {
      const counts = await Promise.all([
        admin.tenant.count({ where: { id: { in: orgs } } }),
        ...["user", "role", "userRoleAssignment", "userPermissionGrant", "userAccessScope", "team", "auditLog"].map((model) => admin[model].count({ where })),
      ]);
      return counts.reduce((sum, count) => sum + count, 0);
    };
    assert.ok((await residue()) > 0, "havia linhas semeadas antes do teardown");
    for (const model of ["auditLog", "userAccessScope", "team", "userPermissionGrant", "userRoleAssignment", "role", "user"]) {
      await admin[model].deleteMany({ where });
    }
    await admin.tenant.deleteMany({ where: { id: { in: orgs } } });
    assert.equal(await residue(), 0, "resíduo zero");
  });
}
