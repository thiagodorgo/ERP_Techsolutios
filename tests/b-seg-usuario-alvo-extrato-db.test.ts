import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import {
  desmontarSessaoReal, montarSessaoReal, novaOrganizacao, novoUsuario, portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";

const permissions = [
  "professional_statements:read", "professional_statements:create", "professional_statements:update",
  "screen:fleet.statement", "screen:fleet.statementDetail",
];
type Profile = { id: string; user_id: string };
let h: SessaoRealHarness;
let server: Server | undefined;
let baseUrl: string;
let tenantId: string;
let a: Profile;
let b: Profile;
let ab: Profile;
let foreign: Profile;
let rf: string;
let rt: string;
let wide: string;

async function account(tenant: string, role: string, yards: string[]) {
  const user = await novoUsuario(h, tenant, randomUUID(), role);
  const user_id = user.userId;
  for (const yard_id of yards) {
    await h.admin.userAccessScope.create({
      data: { tenant_id: tenant, user_id, scope_type: "YARD", yard_id, created_by: user_id, updated_by: user_id },
    });
  }
  return user;
}

async function profile(tenant: string, yards: string[]): Promise<Profile> {
  const user = await account(tenant, "operator", yards);
  return h.admin.operatorProfile.create({
    data: { tenant_id: tenant, user_id: user.userId, full_name: "Profissional" },
    select: { id: true, user_id: true },
  });
}

async function actor(role: string, yards: string[]) {
  const user = await account(tenantId, role, yards);
  const user_id = user.userId;
  if (!yards.length) {
    await h.admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id, scope_type: "ORGANIZATION", created_by: user_id, updated_by: user_id },
    });
  }
  for (const key of permissions) {
    const permission = await ensurePermission(h.admin, key);
    await h.admin.userPermissionGrant.create({
      data: {
        tenant_id: tenantId, user_id, permission_id: permission.id, effect: "allow",
        expires_at: new Date(Date.now() + 86400000), reason: "Teste de extrato",
        created_by: user_id, updated_by: user_id,
      },
    });
  }
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  return signAccessToken({ user_id, tenant_id: tenantId, email: user.email, roles: [role] });
}

before(async () => {
  assert.ok(process.env.DATABASE_URL);
  h = await montarSessaoReal(process.env.DATABASE_URL);
  const [posture] = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  tenantId = (await novaOrganizacao(h, "extrato", { roleKey: "viewer" })).tenantId;
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["finance", "vehicles"] } });
  const other = await novaOrganizacao(h, "extrato-externo", { roleKey: "viewer" });
  foreign = await profile(other.tenantId, []);
  const branchId = await insertFilialSql(h.admin, tenantId);
  const yardA = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "A", address: "Rua A" } });
  const yardB = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "B", address: "Rua B" } });
  a = await profile(tenantId, [yardA.id]);
  b = await profile(tenantId, [yardB.id]);
  ab = await profile(tenantId, [yardA.id, yardB.id]);
  rf = await actor("finance", [yardA.id]);
  rt = await actor("tenant_admin", [yardA.id]);
  wide = await actor("finance", []);

  // A área e a política de Frota fecham o HTTP ao alcance limitado. Os testes de alvo
  // exercitam controlador e serviço reais, isolando esses portões, provados abaixo.
  const { default: express } = await import("express");
  const { attachAuthenticatedActor } = await import("../src/modules/auth/index.js");
  const { createProfessionalStatementRouter } = await import("../src/modules/professional-statements/index.js");
  const app = express();
  app.use(express.json());
  const { ProfessionalStatementController } = await import("../src/modules/professional-statements/professional-statement.controller.js");
  const { createDefaultProfessionalStatementService } = await import("../src/modules/professional-statements/professional-statement.service.js");
  const { tenantContextMiddleware } = await import("../src/modules/core-saas/middleware/tenant-context.middleware.js");
  const { handleAsyncRoute } = await import("../src/modules/core-saas/routes/http.js");
  const controller = new ProfessionalStatementController(createDefaultProfessionalStatementService);
  // Mantém o roteador de produção acessível para provar a recusa anterior ao objeto.
  app.use("/guarded/api/v1", attachAuthenticatedActor(), createProfessionalStatementRouter());
  app.use("/api/v1", attachAuthenticatedActor(), tenantContextMiddleware);
  for (const [method, path, action] of [
    ["get", "", "list"], ["get", "/:groupId", "get"], ["post", "", "create"],
    ["patch", "/:groupId", "update"], ["delete", "/:groupId", "delete"],
  ] as const) {
    app[method]("/api/v1/professional-statements" + path, handleAsyncRoute(async (request, response) => {
      const result = await controller[action](request);
      response.status("status" in result ? result.status : 200).json("body" in result ? result.body : { data: result.data });
    }));
  }
  server = app.listen(0, "127.0.0.1");
  baseUrl = await getBaseUrl(server);
});

after(async () => {
  try {
    if (server) await closeServer(server);
  } finally {
    if (h) await desmontarSessaoReal(h);
  }
});

async function call(token: string, method: string, path: string, body?: unknown, url = baseUrl) {
  const result = await fetch(`${url}/api/v1/professional-statements${path}`, {
    method, headers: { ...portador(token), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: result.status, body: await result.json() };
}

function adjustment(operator_profile_id: string, direction = "debit") {
  return {
    operator_profile_id, direction, description: "Ajuste", amount: 12.34,
    installment_total: 2, first_due_date: "2027-01-10", client_action_id: randomUUID(),
  };
}

async function snapshot() {
  const entries = await h.admin.$queryRaw`
    SELECT p.id, count(e.id)::int AS quantidade, coalesce(sum(e.amount * 100), 0)::bigint AS centavos,
           jsonb_agg(e ORDER BY e.id) FILTER (WHERE e.id IS NOT NULL) AS parcelas
    FROM operator_profiles p
    LEFT JOIN professional_statement_entries e ON e.tenant_id = p.tenant_id AND e.operator_profile_id = p.id
    WHERE p.tenant_id = ${tenantId}::uuid AND p.id IN (${b.id}::uuid, ${ab.id}::uuid)
    GROUP BY p.id ORDER BY p.id
  `;
  const audits = await h.admin.auditLog.count({
    where: { tenant_id: tenantId, action: { startsWith: "professional_statement." } },
  });
  return { entries, audits };
}

async function refused(operation: () => ReturnType<typeof call>) {
  const before = await snapshot();
  const reply = await operation();
  assert.deepEqual(await snapshot(), before);
  return reply;
}

function hidden(reply: Awaited<ReturnType<typeof call>>, reason: string) {
  assert.equal(reply.status, 404);
  assert.equal(reply.body.error.reason, reason);
}

function forbidden(reply: Awaited<ReturnType<typeof call>>) {
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error.reason, "target_not_manageable");
}

test("T-USR-60 · RF e RT só lançam em A, sem alteração nem auditoria nas recusas", async () => {
  for (const token of [rf, rt]) {
    for (const direction of ["debit", "credit"]) {
      const post = (id: string) => refused(() => call(token, "POST", "", adjustment(id, direction)));
      const missing = await post(randomUUID());
      hidden(missing, "operator_profile_not_found");
      assert.deepEqual(await post(b.id), missing);
      assert.deepEqual(await post(foreign.id), missing);
      forbidden(await post(ab.id));
      for (const target of [b, ab]) {
        const original = adjustment(target.id, direction);
        assert.equal((await call(wide, "POST", "", original)).status, 201);
        const replay = await refused(() => call(token, "POST", "", original));
        if (target === b) assert.deepEqual(replay, missing);
        else forbidden(replay);
      }
      const before = await snapshot();
      const created = await call(token, "POST", "", adjustment(a.id, direction));
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.data.operatorProfileId, a.id);
      assert.equal((await snapshot()).audits, before.audits + 1);
    }
  }
});

test("Integração · a trava da área ainda antecede o roteador no app completo", async () => {
  for (const token of [rf, rt]) {
    const reply = await refused(() => call(token, "POST", "", adjustment(b.id), h.baseUrl));
    assert.equal(reply.status, 403);
    assert.equal(reply.body.error.reason, "area_needs_whole_company");
  }
});

test("T-USR-61 · RF e RT leem AB e recebem o mesmo 404 para B e UUID aleatório", async () => {
  const created = await call(wide, "POST", "", adjustment(b.id));
  assert.equal(created.status, 201);
  const groupB = created.body.data.groupId;
  const visible = await call(wide, "POST", "", adjustment(ab.id));
  assert.equal(visible.status, 201);
  const groupAB = visible.body.data.groupId;
  for (const token of [rf, rt]) {
    const ledger = (id: string) => call(token, "GET", "?operator_profile_id=" + id);
    const group = (id: string) => call(token, "GET", "/" + id);
    const missing = await ledger(randomUUID());
    hidden(missing, "operator_profile_not_found");
    assert.deepEqual(await ledger(b.id), missing);
    assert.deepEqual(await ledger(foreign.id), missing);
    const missingGroup = await group(randomUUID());
    hidden(missingGroup, "statement_group_not_found");
    assert.deepEqual(await group(groupB), missingGroup);
    for (const response of [await ledger(ab.id), await group(groupAB), await ledger(a.id)]) {
      assert.equal(response.status, 200);
      const json = JSON.stringify(response.body);
      assert.ok(!json.includes(ab.user_id) && !json.includes(a.user_id));
      assert.doesNotMatch(json, /"(?:userId|user_id)"/);
    }
  }
});

test("T-USR-62 · RF e RT não editam nem retiram B ou AB", async () => {
  async function group(token: string, target: Profile) {
    const reply = await call(token, "POST", "", adjustment(target.id));
    assert.equal(reply.status, 201);
    return reply.body.data.groupId as string;
  }
  const groupB = await group(wide, b);
  const groupAB = await group(wide, ab);
  for (const token of [rf, rt]) {
    const groupA = await group(token, a);
    for (const method of ["PATCH", "DELETE"]) {
      const body = method === "PATCH" ? { description: "Alterado" } : undefined;
      const change = (id: string) => refused(() => call(token, method, "/" + id, body));
      const missing = await change(randomUUID());
      hidden(missing, "statement_group_not_found");
      assert.deepEqual(await change(groupB), missing);
      forbidden(await change(groupAB));
      const accepted = await call(token, method, "/" + groupA, body);
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.data.description, "Alterado");
    }
    hidden(await call(token, "GET", "/" + groupA), "statement_group_not_found");
  }
});

// D-DONO-0101-FROTA-TABELA-APROVADA não abre área sem origem segura de pátio.
test("T-USR-63 · política de Frota recusa o alcance limitado sem revelar o profissional", async () => {
  for (const token of [rf, rt]) {
    const missing = await call(token, "POST", "", adjustment(randomUUID()), baseUrl + "/guarded");
    assert.equal(missing.status, 403);
    assert.equal(missing.body.error.reason, "permission_required");
    for (const target of [a, b, ab, foreign]) {
      assert.deepEqual(await call(token, "POST", "", adjustment(target.id), baseUrl + "/guarded"), missing);
    }
  }
});
