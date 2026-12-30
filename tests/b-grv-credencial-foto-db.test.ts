import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  desmontarSessaoReal,
  montarSessaoReal,
  novaOrganizacao,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRV-CREDENCIAL-FOTO · T07/T09-db/T10-db exigem DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let harnessPromise: Promise<SessaoRealHarness> | undefined;
  const harness = (): Promise<SessaoRealHarness> =>
    (harnessPromise ??= montarSessaoReal(connectionString));

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise.catch(() => undefined);
    if (h) await desmontarSessaoReal(h);
  });

  async function gestor(h: SessaoRealHarness, tenantId: string) {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
    const role =
      (await h.admin.role.findFirst({ where: { tenant_id: tenantId, key: "tenant_admin" } })) ??
      (await h.admin.role.create({
        data: { tenant_id: tenantId, key: "tenant_admin", name: "Administrador", scope: "tenant" },
      }));
    // A emissão cria a unidade e o seu vínculo de pátio padrão.
    for (const key of ["authority_credentials:manage", "screen:registry.authorityCredentials", "authority_units:create", "authority_units:update"]) {
      const permission = await h.admin.permission.upsert({ where: { key }, update: {}, create: { key, description: `Permissão ${key}` } });
      await h.admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }
    const user = await h.admin.user.create({
      data: {
        tenant_id: tenantId,
        name: "Gestor de credenciais",
        email: `grv-cred-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`,
        status: "active",
      },
    });
    await h.admin.userRoleAssignment.create({
      data: { tenant_id: tenantId, user_id: user.id, role_id: role.id },
    });
    await h.admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    const token = await signAccessToken({
      user_id: user.id,
      tenant_id: tenantId,
      email: user.email,
      roles: ["tenant_admin"],
    });
    return { headers: { authorization: `Bearer ${token}` }, userId: user.id };
  }

  // A unidade é escrita em texto no cadastro; aqui nasce só o pátio que ela atende.
  async function unidade(h: SessaoRealHarness, tenantId: string, tag: string): Promise<{ readonly name: string; readonly yardId: string }> {
    const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, tenantId), name: `Pátio ${tag}`, address: `Endereço ${tag}` } });
    return { name: `Unidade ${tag}`, yardId: yard.id };
  }
  type Unidade = Awaited<ReturnType<typeof unidade>>;

  let setupPromise: Promise<{
    h: SessaoRealHarness;
    orgA: Awaited<ReturnType<typeof novaOrganizacao>>;
    orgB: Awaited<ReturnType<typeof novaOrganizacao>>;
    orgC: Awaited<ReturnType<typeof novaOrganizacao>>;
    actorA: Awaited<ReturnType<typeof gestor>>;
    actorB: Awaited<ReturnType<typeof gestor>>;
    actorC: Awaited<ReturnType<typeof gestor>>;
    unitA1: Unidade;
    unitA2: Unidade;
    unitB: Unidade;
    unitC: Unidade;
  }> | undefined;

  const setup = () =>
    (setupPromise ??= (async () => {
      const h = await harness();
      const orgA = await novaOrganizacao(h, "grv-cred-a");
      const orgB = await novaOrganizacao(h, "grv-cred-b");
      const orgC = await novaOrganizacao(h, "grv-cred-c");
      const actorA = await gestor(h, orgA.tenantId);
      const actorB = await gestor(h, orgB.tenantId);
      const actorC = await gestor(h, orgC.tenantId);
      const unitA1 = await unidade(h, orgA.tenantId, "a-p1");
      const unitA2 = await unidade(h, orgA.tenantId, "a-p2");
      const unitB = await unidade(h, orgB.tenantId, "b");
      const unitC = await unidade(h, orgC.tenantId, "c");
      return { h, orgA, orgB, orgC, actorA, actorB, actorC, unitA1, unitA2, unitB, unitC };
    })());

  async function criar(
    h: SessaoRealHarness,
    headers: Record<string, string>,
    unit: Unidade,
    username: string,
    canUploadPhotos = false,
  ) {
    return requestJson(h.baseUrl, "/api/v1/authority-credentials", {
      method: "POST",
      headers,
      body: {
        authority_name: "Órgão Central",
        username,
        authority_unit_name: unit.name,
        yard_id: unit.yardId,
        agent_phone: "11988887777",
        agent_email: "agente@example.com",
        can_upload_photos: canUploadPhotos,
      },
    });
  }

  test("GRV-CRED-07 três organizações: 404 uniforme e valor intacto; admin lista todos os pátios da organização", async () => {
    const { h, orgA, actorA, actorB, actorC, unitA1, unitA2, unitB, unitC } = await setup();
    const createdA1 = await criar(h, actorA.headers, unitA1, "grv.t07.a1");
    const createdA2 = await criar(h, actorA.headers, unitA2, "grv.t07.a2");
    const createdB = await criar(h, actorB.headers, unitB, "grv.t07.b");
    const createdC = await criar(h, actorC.headers, unitC, "grv.t07.c");
    assert.equal(createdA1.status, 201);
    assert.equal(createdA2.status, 201);
    assert.equal(createdB.status, 201);
    assert.equal(createdC.status, 201);
    const idA1 = (createdA1.body.data as { id: string }).id;
    const idA2 = (createdA2.body.data as { id: string }).id;
    const idB = (createdB.body.data as { id: string }).id;
    const idC = (createdC.body.data as { id: string }).id;

    const listed = await requestJson(h.baseUrl, "/api/v1/authority-credentials", {
      method: "GET",
      headers: actorA.headers,
    });
    assert.equal(listed.status, 200);
    const listedIds = (listed.body.data as Array<{ id: string }>).map((item) => item.id).sort();
    assert.deepEqual(listedIds, [idA1, idA2].sort(), "admin de A vê P1 e P2 de A e nenhuma credencial externa");

    const changed = await requestJson(h.baseUrl, `/api/v1/authority-credentials/${idA1}/photo-upload`, {
      method: "POST",
      headers: actorA.headers,
      body: { can_upload_photos: true },
    });
    assert.equal(changed.status, 200);
    assert.equal((changed.body.data as { canUploadPhotos: boolean }).canUploadPhotos, true);

    const foreignResponses = [];
    for (const credentialId of [idB, idC, crypto.randomUUID()]) {
      foreignResponses.push(await requestJson(h.baseUrl, `/api/v1/authority-credentials/${credentialId}/photo-upload`, {
        method: "POST",
        headers: actorA.headers,
        body: { can_upload_photos: true },
      }));
    }
    assert.deepEqual(foreignResponses.map((item) => item.status), [404, 404, 404]);
    assert.deepEqual(foreignResponses[0]!.body, foreignResponses[2]!.body);
    assert.deepEqual(foreignResponses[1]!.body, foreignResponses[2]!.body);
    const unchangedB = await h.admin.authorityCredential.findUnique({ where: { id: idB } });
    const unchangedC = await h.admin.authorityCredential.findUnique({ where: { id: idC } });
    assert.equal(unchangedB?.can_upload_photos, false);
    assert.equal(unchangedC?.can_upload_photos, false);

    const logs = await h.admin.auditLog.findMany({
      where: { tenant_id: orgA.tenantId, action: "authority_credential.photo_upload_changed" },
    });
    assert.equal(logs.length, 1);
    const metadata = logs[0]!.metadata as Record<string, unknown>;
    assert.equal(metadata.oldValue, false);
    assert.equal(metadata.newValue, true);
    assert.equal(JSON.stringify(metadata).includes("tenant_id"), false);
  });

  test("GRV-CRED-09-db unidade com pátio é obrigatória e cross-org não cria", async () => {
    const { h, orgA, actorA, unitB: foreign } = await setup();
    const valid = await unidade(h, orgA.tenantId, "t09-valida");
    const before = await h.admin.authorityCredential.count({ where: { tenant_id: orgA.tenantId } });

    const enviar = (campos: Record<string, unknown>) => requestJson(h.baseUrl, "/api/v1/authority-credentials", {
      method: "POST",
      headers: actorA.headers,
      body: { authority_name: "Órgão", agent_phone: "11988887777", agent_email: "agente@example.com", ...campos },
    });
    const missing = await enviar({ username: "grv.t09.missing", yard_id: valid.yardId });
    const noYard = await enviar({ username: "grv.t09.no-yard", authority_unit_name: valid.name });
    const otherTenant = await criar(h, actorA.headers, foreign, "grv.t09.foreign");
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.reason, "authority_unit_name_required");
    assert.equal(noYard.status, 400);
    assert.equal(noYard.body.error.reason, "yard_id_required");
    assert.equal(otherTenant.status, 404);
    assert.equal(otherTenant.body.error.reason, "yard_not_found");
    assert.equal(await h.admin.authorityCredential.count({ where: { tenant_id: orgA.tenantId } }), before);

    const accepted = await criar(h, actorA.headers, valid, "grv.t09.valid");
    assert.equal(accepted.status, 201);
    assert.equal(await h.admin.authorityCredential.count({ where: { tenant_id: orgA.tenantId } }), before + 1);
  });

  test("GRV-CRED-10-db suspend/reactivate de REVOKED dão 409 sem mudar status nem updated_at", async () => {
    const { h, actorA, unitA1 } = await setup();
    const created = await criar(h, actorA.headers, unitA1, "grv.t10.terminal");
    assert.equal(created.status, 201);
    const id = (created.body.data as { id: string }).id;
    const revoked = await requestJson(h.baseUrl, `/api/v1/authority-credentials/${id}/revoke`, {
      method: "POST",
      headers: actorA.headers,
      body: {},
    });
    assert.equal(revoked.status, 200);
    const terminal = await h.admin.authorityCredential.findUniqueOrThrow({ where: { id } });

    for (const action of ["suspend", "reactivate"] as const) {
      const response = await requestJson(h.baseUrl, `/api/v1/authority-credentials/${id}/${action}`, {
        method: "POST",
        headers: actorA.headers,
        body: {},
      });
      assert.equal(response.status, 409);
      assert.equal(response.body.error.reason, "revoked_is_terminal");
      const persisted = await h.admin.authorityCredential.findUniqueOrThrow({ where: { id } });
      assert.equal(persisted.status, "REVOKED");
      assert.equal(persisted.updated_at.toISOString(), terminal.updated_at.toISOString());
    }
  });
}
