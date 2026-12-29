import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import {
  administradorDe,
  desmontarSessaoReal,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

const url = process.env.CORE_SAAS_PERSISTENCE === "memory" ? undefined : process.env.DATABASE_URL;
process.env.CORE_SAAS_PERSISTENCE = url ? "prisma" : "memory";
process.env.LOG_LEVEL = "silent";

type UserRow = { id: string; status: string; invitationPending: boolean };

async function listUsers(base: string, headers: Record<string, string>): Promise<UserRow[]> {
  const response = await fetch(`${base}/api/v1/users`, { headers });
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return (JSON.parse(body) as { data: UserRow[] }).data;
}

if (!url) {
  test("a lista em memória mantém status e publica o indicador só para usuários listados", async () => {
    const [
      { createApp },
      { CoreSaasRegistry },
      { MemoryCoreSaasAdapter },
      { InMemoryCoreSaasStore },
    ] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
    const tenantId = registry.createTenant({ name: "Organização A" }).id;
    const otherTenantId = registry.createTenant({ name: "Organização B" }).id;
    const actor = registry.createUser({ tenantId, name: "Administrador", email: "admin@example.com", roles: ["tenant_admin"] });
    const invited = registry.createUser({ tenantId, name: "Pessoa convidada", email: "convite@example.com", roles: ["operator"] });
    const foreign = registry.createUser({ tenantId: otherTenantId, name: "Outra pessoa", email: "outra@example.com", roles: ["operator"] });
    const service = new MemoryCoreSaasAdapter(registry);
    const server = createApp(service).listen(0);
    try {
      const base = await getBaseUrl(server);
      const headers = { "x-tenant-id": tenantId, "x-user-id": actor.id, "x-roles": "tenant_admin" };
      const original = await listUsers(base, headers);
      assert.equal(original.length, 2);
      assert.deepEqual(
        Object.fromEntries(original.map((row) => [row.id, [row.status, row.invitationPending]])),
        { [actor.id]: [actor.status, false], [invited.id]: [invited.status, false] },
      );

      const requestedTenants: string[] = [];
      service.listPendingInvitationUserIds = async (selectedTenantId) => {
        requestedTenants.push(selectedTenantId);
        return [invited.id, foreign.id];
      };
      const projected = await listUsers(base, headers);
      assert.deepEqual(requestedTenants, [tenantId]);
      assert.equal(projected.length, 2);
      assert.deepEqual(
        Object.fromEntries(projected.map((row) => [row.id, [row.status, row.invitationPending]])),
        { [actor.id]: [actor.status, false], [invited.id]: [invited.status, true] },
      );
    } finally {
      await closeServer(server);
    }
  });

  test("a consulta Prisma exige convite com expiração posterior à consulta", async () => {
    // O import inicializa o cliente compartilhado, mas a consulta usa apenas o dublê abaixo.
    process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    const tenantId = randomUUID();
    const startedAt = Date.now();
    const tx = {
      $executeRaw: async () => 0,
      user: {
        findMany: async ({ where }: Prisma.UserFindManyArgs) => {
          const expiresAt = where?.user_invitations?.some?.expires_at;
          const cutoff = typeof expiresAt === "object" && expiresAt !== null && "gt" in expiresAt ? expiresAt.gt : undefined;
          assert.ok(cutoff instanceof Date, "o Prisma deve receber expires_at.gt");
          assert.ok(cutoff.getTime() >= startedAt && cutoff.getTime() <= Date.now());
          return [];
        },
      },
    };
    const client = { $transaction: (run: (transaction: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient;
    await new PrismaCoreSaasService(undefined, client).listPendingInvitationUserIds(tenantId);
  });
} else {
  process.env.JWT_SECRET ||= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harness: SessaoRealHarness;
  let tenantId: string;
  let otherTenantId: string;
  let admin: Awaited<ReturnType<typeof administradorDe>>;
  let otherAdmin: Awaited<ReturnType<typeof administradorDe>>;
  const tag = randomUUID().slice(0, 8);

  before(async () => {
    harness = await montarSessaoReal(url);
    tenantId = (await novaOrganizacao(harness, "convite-pendente-a")).tenantId;
    otherTenantId = (await novaOrganizacao(harness, "convite-pendente-b")).tenantId;
    admin = await administradorDe(harness, tenantId);
    otherAdmin = await administradorDe(harness, otherTenantId);
    for (const [tenant, actor] of [[tenantId, admin], [otherTenantId, otherAdmin]] as const) {
      await harness.admin.userAccessScope.create({ data: {
        tenant_id: tenant, user_id: actor.userId, scope_type: "ORGANIZATION",
        created_by: actor.userId, updated_by: actor.userId,
      } });
    }
  });

  after(async () => {
    if (harness) await desmontarSessaoReal(harness);
  });

  async function createTarget(tenant: string, name: string, status: "active" | "inactive" = "active") {
    return harness.admin.user.create({ data: {
      tenant_id: tenant, name, email: `pendente-${name}-${tag}@example.com`, status,
    } });
  }

  async function invite(
    tenant: string,
    target: { id: string; email: string },
    state: "open" | "used" | "revoked" | "expired" = "open",
  ) {
    const now = Date.now();
    await harness.admin.userInvitation.create({ data: {
      tenant_id: tenant,
      user_id: target.id,
      email: target.email,
      token_hash: randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", ""),
      ...(state === "expired" ? { created_at: new Date(now - 120_000) } : {}),
      expires_at: new Date(now + (state === "expired" ? -60_000 : 86_400_000)),
      used_at: state === "used" ? new Date(now) : null,
      revoked_at: state === "revoked" ? new Date(now) : null,
    } });
  }

  test("lista marca convite pendente so para quem tem convite aberto e nao criou senha", async () => {
    const provisional = await novoUsuario(harness, tenantId, "provisoria");
    await harness.admin.localAuthCredential.update({
      where: { tenant_id_user_id: { tenant_id: tenantId, user_id: provisional.userId } },
      data: { must_change_password: true },
    });
    const own = await novoUsuario(harness, tenantId, "propria");
    const withoutPassword = await createTarget(tenantId, "sem-credencial");
    const inactive = await createTarget(tenantId, "inativo", "inactive");
    const used = await createTarget(tenantId, "usado");
    const revoked = await createTarget(tenantId, "revogado");
    const expired = await createTarget(tenantId, "vencido");
    const withoutInvitation = await createTarget(tenantId, "sem-convite");

    await invite(tenantId, { id: provisional.userId, email: provisional.email });
    await invite(tenantId, { id: own.userId, email: own.email });
    await invite(tenantId, withoutPassword);
    await invite(tenantId, inactive);
    await invite(tenantId, used, "used");
    await invite(tenantId, revoked, "revoked");
    await invite(tenantId, expired, "expired");

    const rows = await listUsers(harness.baseUrl, admin.headers);
    const cases = [
      [provisional.userId, "active", true, "provisória"],
      [own.userId, "active", false, "senha própria"],
      [withoutPassword.id, "active", true, "sem credencial"],
      [inactive.id, "inactive", false, "inativo"],
      [used.id, "active", false, "usado"],
      [revoked.id, "active", false, "revogado"],
      [expired.id, "active", false, "vencido"],
      [withoutInvitation.id, "active", false, "sem convite"],
    ] as const;
    for (const [id, status, pending, label] of cases) {
      const row = rows.find((item) => item.id === id);
      assert.ok(row, label);
      assert.deepEqual([row.status, row.invitationPending], [status, pending], label);
    }
  });

  test("convite pendente de outra organizacao nao aparece", async () => {
    const foreign = await createTarget(otherTenantId, "outra-organizacao");
    await invite(otherTenantId, foreign);
    const own = await createTarget(tenantId, "mesma-organizacao");
    const rows = await listUsers(harness.baseUrl, admin.headers);
    assert.ok(!rows.some((row) => row.id === foreign.id));
    assert.equal(rows.find((row) => row.id === own.id)?.invitationPending, false);
    const otherRows = await listUsers(harness.baseUrl, otherAdmin.headers);
    assert.equal(otherRows.find((row) => row.id === foreign.id)?.invitationPending, true);
  });

  test("a lista mantém o recorte por pátio quando há convites vigentes", async () => {
    const scoped = await administradorDe(harness, tenantId);
    const visible = await createTarget(tenantId, "patio-visivel");
    const hidden = await createTarget(tenantId, "patio-fora-do-alcance");
    const yard = async (name: string) => harness.admin.yard.create({ data: {
      tenant_id: tenantId, branch_id: await insertFilialSql(harness.admin, tenantId), name, address: "Rua do teste", address_city: "Cidade", address_state: "SP",
    } });
    const yardA = await yard("Pátio A");
    const yardB = await yard("Pátio B");
    for (const [userId, yardId] of [[scoped.userId, yardA.id], [visible.id, yardA.id], [hidden.id, yardB.id]] as const) {
      await harness.admin.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yardId,
        created_by: userId, updated_by: userId,
      } });
    }
    await invite(tenantId, visible);
    await invite(tenantId, hidden);

    const rows = await listUsers(harness.baseUrl, scoped.headers);
    assert.equal(rows.find((row) => row.id === visible.id)?.invitationPending, true);
    assert.ok(!rows.some((row) => row.id === hidden.id));
  });
}
