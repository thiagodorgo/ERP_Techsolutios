import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before, mock } from "node:test";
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

// B-USUARIO-CONVITE-EMAIL F5/Q6 (D-DONO-2712-CONVITE-VENCIDO-NA-LISTA) — convite vencido sem senha criada
// aparece na lista como vencido (`invitationExpired`), sem mudar o status gravado e sem tocar o reenvio.
const url = process.env.CORE_SAAS_PERSISTENCE === "memory" ? undefined : process.env.DATABASE_URL;
process.env.CORE_SAAS_PERSISTENCE = url ? "prisma" : "memory";
process.env.LOG_LEVEL = "silent";

type UserRow = { id: string; status: string; invitationPending: boolean; invitationExpired: boolean };

async function listUsersRaw(base: string, headers: Record<string, string>): Promise<{ rows: UserRow[]; body: string }> {
  const response = await fetch(`${base}/api/v1/users`, { headers });
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return { rows: (JSON.parse(body) as { data: UserRow[] }).data, body };
}

async function listUsers(base: string, headers: Record<string, string>): Promise<UserRow[]> {
  return (await listUsersRaw(base, headers)).rows;
}

if (!url) {
  test("a lista em memória publica invitationExpired só para os ids visíveis devolvidos pela seleção", async () => {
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
        Object.fromEntries(original.map((row) => [row.id, [row.status, row.invitationPending, row.invitationExpired]])),
        { [actor.id]: [actor.status, false, false], [invited.id]: [invited.status, false, false] },
      );

      const calls: Array<[string, readonly string[]]> = [];
      service.listExpiredInvitationUserIds = async (selectedTenantId, selectedUserIds) => {
        calls.push([selectedTenantId, selectedUserIds]);
        return [invited.id, foreign.id];
      };
      const projected = await listUsers(base, headers);
      assert.equal(calls.length, 1);
      assert.equal(calls[0][0], tenantId);
      assert.deepEqual([...calls[0][1]].sort(), [actor.id, invited.id].sort());
      assert.equal(projected.length, 2);
      assert.deepEqual(
        Object.fromEntries(projected.map((row) => [row.id, [row.status, row.invitationPending, row.invitationExpired]])),
        { [actor.id]: [actor.status, false, false], [invited.id]: [invited.status, false, true] },
      );
    } finally {
      await closeServer(server);
    }
  });

  test("a consulta Prisma de vencidos captura um único instante, fronteira lte e conjunto de ids", async () => {
    // O import inicializa o cliente compartilhado, mas a consulta usa apenas o dublê abaixo.
    process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    const tenantId = randomUUID();
    const visibleIds = [randomUUID(), randomUUID()];
    const startedAt = Date.now();
    let captured: Prisma.UserWhereInput | undefined;
    const tx = {
      $executeRaw: async () => 0,
      user: {
        findMany: async ({ where }: Prisma.UserFindManyArgs) => {
          captured = where;
          return [];
        },
      },
    };
    const client = { $transaction: (run: (transaction: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient;
    const service = new PrismaCoreSaasService(undefined, client);
    assert.deepEqual(await service.listExpiredInvitationUserIds(tenantId, visibleIds), []);
    assert.deepEqual(await service.listExpiredInvitationUserIds(tenantId, []), []);

    assert.ok(captured, "a consulta recebe o where");
    assert.equal(captured.tenant_id, tenantId);
    assert.equal(captured.status, "active");
    assert.deepEqual(captured.id, { in: visibleIds });
    const invitations = captured.user_invitations as Prisma.UserInvitationListRelationFilter;
    const some = invitations.some as Prisma.UserInvitationWhereInput;
    const none = invitations.none as Prisma.UserInvitationWhereInput;
    assert.equal(some.used_at, null);
    assert.equal(some.revoked_at, null);
    assert.equal(none.used_at, null);
    assert.equal(none.revoked_at, null);
    const someExpires = some.expires_at as { lte?: unknown; lt?: unknown };
    const noneExpires = none.expires_at as { gt?: unknown };
    assert.ok(someExpires.lte instanceof Date, "o vencido usa expires_at <= agora (lte, não lt)");
    assert.equal(someExpires.lt, undefined);
    assert.ok(noneExpires.gt instanceof Date, "sem convite utilizável é expires_at > agora");
    assert.equal(someExpires.lte.getTime(), noneExpires.gt.getTime(), "as duas condições usam o mesmo instante");
    assert.ok(someExpires.lte.getTime() >= startedAt && someExpires.lte.getTime() <= Date.now());
    const credentials = captured.local_auth_credentials as { none?: { must_change_password?: boolean } };
    assert.deepEqual(credentials.none, { must_change_password: false }, "credencial provisória continua sem senha criada");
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
    tenantId = (await novaOrganizacao(harness, "convite-vencido-a")).tenantId;
    otherTenantId = (await novaOrganizacao(harness, "convite-vencido-b")).tenantId;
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
      tenant_id: tenant, name, email: `vencido-${name}-${tag}@example.com`, status,
    } });
  }

  const tokenHash = () => randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");

  async function invite(
    tenant: string,
    target: { id: string; email: string },
    options: { expiresAt?: Date; used?: boolean; revoked?: boolean; hash?: string } = {},
  ) {
    const now = Date.now();
    const expiresAt = options.expiresAt ?? new Date(now - 60_000);
    return harness.admin.userInvitation.create({ data: {
      tenant_id: tenant,
      user_id: target.id,
      email: target.email,
      token_hash: options.hash ?? tokenHash(),
      created_at: new Date(expiresAt.getTime() - 86_400_000),
      expires_at: expiresAt,
      used_at: options.used ? new Date(now) : null,
      revoked_at: options.revoked ? new Date(now) : null,
    } });
  }

  test("lista marca convite vencido no instante exato da expiracao para quem nao criou senha", async () => {
    const target = await createTarget(tenantId, "instante-da-expiracao");
    const instant = new Date();
    await invite(tenantId, target, { expiresAt: instant });

    // Relógio controlado: o serviço captura `new Date()` congelado no instante da expiração.
    // Com `lte` o convite no instante está vencido; com `lt` (mutação M-Q6-CONVITE) não estaria.
    let rows: UserRow[];
    mock.timers.enable({ apis: ["Date"] });
    try {
      mock.timers.setTime(instant.getTime());
      rows = await listUsers(harness.baseUrl, admin.headers);
    } finally {
      mock.timers.reset();
    }

    const row = rows.find((item) => item.id === target.id);
    assert.ok(row, "o alvo está na lista");
    assert.deepEqual(
      [row.status, row.invitationExpired, row.invitationPending],
      ["active", true, false],
      "expires_at == agora: vencido pela fronteira <=, nunca pendente",
    );
  });

  test("convite vigente e coexistencia de vencido com vigente nao aparecem como vencidos", async () => {
    const vigente = await createTarget(tenantId, "convite-vigente");
    await invite(tenantId, vigente, { expiresAt: new Date(Date.now() + 3_600_000) });
    const coexistente = await createTarget(tenantId, "vencido-e-vigente");
    // O banco aceita no máximo um convite ABERTO por usuário (índice único parcial
    // `user_invitations_one_open_per_user_key`, WHERE used_at IS NULL AND revoked_at IS NULL): a coexistência
    // representável é a que o reenvio (replaceInvitation) produz — o vencido antigo revogado e o vigente aberto.
    await invite(tenantId, coexistente, { expiresAt: new Date(Date.now() - 120_000), revoked: true });
    await invite(tenantId, coexistente, { expiresAt: new Date(Date.now() + 3_600_000) });

    const rows = await listUsers(harness.baseUrl, admin.headers);
    const vigenteRow = rows.find((item) => item.id === vigente.id);
    const coexistenteRow = rows.find((item) => item.id === coexistente.id);
    assert.ok(vigenteRow && coexistenteRow, "os dois alvos estão na lista");
    assert.deepEqual([vigenteRow.status, vigenteRow.invitationExpired, vigenteRow.invitationPending], ["active", false, true], "vigente");
    assert.deepEqual([coexistenteRow.status, coexistenteRow.invitationExpired, coexistenteRow.invitationPending], ["active", false, true], "vencido + vigente é tratado como vigente");
  });

  test("senha propria, convite usado ou revogado e usuario inativo nao aparecem como vencidos", async () => {
    const ownPassword = await novoUsuario(harness, tenantId, "senha-propria");
    await invite(tenantId, { id: ownPassword.userId, email: ownPassword.email });
    const provisional = await novoUsuario(harness, tenantId, "senha-provisoria");
    await harness.admin.localAuthCredential.update({
      where: { tenant_id_user_id: { tenant_id: tenantId, user_id: provisional.userId } },
      data: { must_change_password: true },
    });
    await invite(tenantId, { id: provisional.userId, email: provisional.email });
    const used = await createTarget(tenantId, "convite-usado");
    await invite(tenantId, used, { used: true });
    const revoked = await createTarget(tenantId, "convite-revogado");
    await invite(tenantId, revoked, { revoked: true });
    const inactive = await createTarget(tenantId, "usuario-inativo", "inactive");
    await invite(tenantId, inactive);
    const withoutInvitation = await createTarget(tenantId, "sem-convite");

    const rows = await listUsers(harness.baseUrl, admin.headers);
    const cases = [
      [ownPassword.userId, "active", false, false, "senha própria"],
      [provisional.userId, "active", true, false, "credencial provisória é senha ainda não criada"],
      [used.id, "active", false, false, "convite usado"],
      [revoked.id, "active", false, false, "convite revogado"],
      [inactive.id, "inactive", false, false, "usuário inativo"],
      [withoutInvitation.id, "active", false, false, "sem convite"],
    ] as const;
    for (const [id, status, expired, pending, label] of cases) {
      const row = rows.find((item) => item.id === id);
      assert.ok(row, label);
      assert.deepEqual([row.status, row.invitationExpired, row.invitationPending], [status, expired, pending], label);
    }
  });

  test("convite vencido de outra organizacao nao marca a lista", async () => {
    const foreign = await createTarget(otherTenantId, "outra-organizacao");
    await invite(otherTenantId, foreign);
    const own = await createTarget(tenantId, "mesma-organizacao");

    const rows = await listUsers(harness.baseUrl, admin.headers);
    assert.ok(!rows.some((row) => row.id === foreign.id), "usuário da organização B não aparece na lista A");
    assert.equal(rows.find((row) => row.id === own.id)?.invitationExpired, false);

    const otherRows = await listUsers(harness.baseUrl, otherAdmin.headers);
    assert.equal(otherRows.find((row) => row.id === foreign.id)?.invitationExpired, true, "na organização B o vencido aparece");
  });

  test("o indicador de vencido respeita o recorte de leitura da lista", async () => {
    const scoped = await administradorDe(harness, tenantId);
    const visible = await createTarget(tenantId, "patio-visivel-vencido");
    const hidden = await createTarget(tenantId, "patio-fora-do-alcance-vencido");
    const yard = async (name: string) => harness.admin.yard.create({ data: {
      tenant_id: tenantId, branch_id: await insertFilialSql(harness.admin, tenantId), name, address: "Rua do teste", address_city: "Cidade", address_state: "SP",
    } });
    const yardA = await yard("Pátio A vencido");
    const yardB = await yard("Pátio B vencido");
    for (const [userId, yardId] of [[scoped.userId, yardA.id], [visible.id, yardA.id], [hidden.id, yardB.id]] as const) {
      await harness.admin.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yardId,
        created_by: userId, updated_by: userId,
      } });
    }
    await invite(tenantId, visible);
    await invite(tenantId, hidden);

    const rows = await listUsers(harness.baseUrl, scoped.headers);
    assert.equal(rows.find((row) => row.id === visible.id)?.invitationExpired, true, "visível com convite vencido");
    assert.ok(!rows.some((row) => row.id === hidden.id), "fora do alcance não aparece nem é marcado");
  });

  test("a lista expoe invitationExpired booleano sem token nem dados da credencial", async () => {
    const target = await createTarget(tenantId, "sem-fuga");
    const hash = tokenHash();
    await invite(tenantId, target, { hash });

    const { rows, body } = await listUsersRaw(harness.baseUrl, admin.headers);
    assert.equal(rows.find((row) => row.id === target.id)?.invitationExpired, true);
    for (const row of rows) {
      assert.equal(typeof row.invitationExpired, "boolean", `invitationExpired booleano em ${row.id}`);
    }
    assert.ok(!body.includes(hash), "a resposta não vaza o hash do convite");
    assert.ok(!body.includes("token_hash"), "a resposta não expõe campo de token");
    assert.ok(!body.includes("must_change_password"), "a resposta não expõe campo da credencial");
  });
}
