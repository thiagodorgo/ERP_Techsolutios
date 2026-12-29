import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("b-leg-m07-02-nfse-permissions-db exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { setTenantRlsContext } = await import("../src/database/rls.js");
  const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
  const { UserPermissionGrantRepository, UserRoleRepository } = await import("../src/modules/core-saas/repositories/index.js");
  const { withRoleCatalogLock } = await import("./helpers/auth-identity-fixture.js");
  const { ensureSharedGlobalRole } = await import("./helpers/shared-global-roles.js");

  const client = createPrismaClient(connectionString);
  const createdTenants: string[] = [];

  // Os papéis canônicos (tenant_admin/manager/finance/operator) e os grants que a migração 02a-2 reconcilia
  // vivem na TABELA e só existem num banco PROVISIONADO (migrate + seed). O job `backend` roda com o banco
  // apenas migrado (sem seed) e em paralelo — ali só existem os papéis `legacy_*`, então estas asserções de
  // conjunto exato são não-determinísticas. A paridade catálogo × banco corre no job `backend-postgres`
  // (RBAC_DB_PARITY=1, seed), como `permission-catalog-db-parity.test.ts`. Por isso o T-09-P2-DB tem registro
  // CONDICIONAL (forma das irmãs, `b-leg-m07-07-screen-migration-drill-db`), não `skip`: o job `backend` tem orçamento
  // de 2 pulos (scripts/run-backend-tests.mjs). O T-09-P2-I não depende do seed: obtém o papel global `operator` pelo
  // helper compartilhado (`ensureSharedGlobalRole`) e roda nos dois jobs.
  const PROVISIONADO = process.env.RBAC_DB_PARITY === "1";

  after(async () => {
    for (const tenantId of createdTenants) {
      // Ordem importa: grants/atribuições referenciam o usuário com RESTRICT; o usuário
      // referencia o tenant com RESTRICT. Apagar filhos antes do tenant evita violação de FK.
      await client.userPermissionGrant.deleteMany({ where: { tenant_id: tenantId } });
      await client.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
      await client.user.deleteMany({ where: { tenant_id: tenantId } });
      await client.branch.deleteMany({ where: { tenant_id: tenantId } });
      await client.tenant.deleteMany({ where: { id: tenantId } });
    }
    await client.$disconnect();
  });

  // A migração insere concessões para TODO papel com essas chaves, inclusive os de organizações que outras suítes
  // criam e apagam em paralelo (23503). O rerun roda num banco só deste teste, migrado e provisionado como o do job.
  async function createProvisionedDatabase() {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const base = decodeURIComponent(new URL(connectionString!).pathname.replace(/^\//, "")) || "postgres";
    const name = `${base.slice(0, 40)}_m0702_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    assert.match(name, /^[a-z0-9_]+$/);
    await client.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    const drop = async () => {
      await client.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    };
    try {
      const target = new URL(connectionString!);
      target.pathname = `/${name}`;
      const options = { cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" as const };
      const prismaCli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], options);
      execFileSync(process.execPath, ["--import", "tsx", "prisma/seed.ts"], options);
      return { url: target.toString(), drop };
    } catch (error) {
      await drop();
      throw error;
    }
  }

  if (PROVISIONADO) test("T-09-P2-DB migração concede conjunto exato das duas chaves aos três papéis, rerun não duplica e não cria grant individual", async () => {
    const own = await createProvisionedDatabase();
    const db = createPrismaClient(own.url);
    try {
      const migrationSql = await readFile(
        new URL("../prisma/migrations/20261211150000_grant_nfse_issue_screen/migration.sql", import.meta.url),
        "utf8",
      );
      const individualBefore = await db.userPermissionGrant.count({
        where: { permission: { key: { in: ["fiscal_documents:issue", "screen:patios:processo:nfse"] } } },
      });
      await withRoleCatalogLock(db, async (tx) => {
        await tx.$executeRawUnsafe(migrationSql);
        await tx.$executeRawUnsafe(migrationSql);
      });

      const grants = (await db.$queryRawUnsafe(
        `SELECT p.key AS permission, r.key AS role
           FROM role_permissions rp
           JOIN roles r ON r.id = rp.role_id
           JOIN permissions p ON p.id = rp.permission_id
          WHERE p.key IN ('fiscal_documents:issue', 'screen:patios:processo:nfse')
            AND r.tenant_id IS NULL
          ORDER BY p.key, r.key`,
      )) as Array<{ permission: string; role: string }>;
      const byPermission = (permission: string) => grants.filter((row) => row.permission === permission).map((row) => row.role);

      // Só corre sob RBAC_DB_PARITY=1 (banco semeado): o conjunto é o provisionado. `super_admin` recebe
      // `fiscal_documents:issue` e a chave de tela pela herança global do catálogo semeado; a migração 02a-2
      // reconcilia tenant_admin/manager/finance; os três `legacy_*` vêm da concessão legada anterior.
      assert.deepEqual(
        byPermission("fiscal_documents:issue"),
        ["finance", "legacy_complement_issue_fiscal_document", "legacy_unit_authority_manager", "legacy_unit_manager", "manager", "super_admin", "tenant_admin"],
      );
      assert.deepEqual(
        byPermission("screen:patios:processo:nfse"),
        ["finance", "manager", "super_admin", "tenant_admin"],
      );

      const duplicates = (await db.$queryRawUnsafe(
        `SELECT role_id, permission_id, count(*)::int AS n
           FROM role_permissions
          GROUP BY role_id, permission_id HAVING count(*) > 1`,
      )) as Array<{ n: number }>;
      assert.deepEqual(duplicates, [], "o rerun idempotente não duplica grants");
      const individualAfter = await db.userPermissionGrant.count({
        where: { permission: { key: { in: ["fiscal_documents:issue", "screen:patios:processo:nfse"] } } },
      });
      assert.equal(individualAfter, individualBefore, "a migração não cria concessão individual");
    } finally {
      await db.$disconnect();
      await own.drop();
    }
  });

  test("T-09-P2-I grant individual vigente das duas chaves emite só no próprio pátio; expirado, revogado ou deny recusa", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const tenant = await client.tenant.create({ data: { name: `Grant NFS-e ${suffix}`, slug: `grant-nfse-${suffix}` } });
    createdTenants.push(tenant.id);

    // Datas relativas ao "agora" — grants fixos no passado (2026-12-10..12) virariam "expirados"
    // quando o relógio da máquina avançasse, transformando o cenário "vigente" em falso negativo.
    const DAY = 86_400_000;
    const activeStart = new Date(Date.now() - DAY);
    const activeEnd = new Date(Date.now() + DAY);
    const expiredStart = new Date(Date.now() - 2 * DAY);
    const expiredEnd = new Date(Date.now() - DAY);

    // Papel global de catálogo: no job `backend` (migrado, sem seed) pode faltar; nasce pelo helper compartilhado,
    // sob a trava do provisionamento, e nunca é apagado (tests/helpers/shared-global-roles.ts).
    const operator = await ensureSharedGlobalRole(client, { key: "operator" });
    const seeded = await withRoleCatalogLock(client, async (tx) => {
      await setTenantRlsContext(tx, tenant.id);
      const user = await tx.user.create({
        data: { tenant_id: tenant.id, name: "Operador com liberação", email: `grant-nfse-${suffix}@example.invalid`, status: "active" },
      });
      await new UserRoleRepository(tx).assignRole({ tenant_id: tenant.id, user_id: user.id, role_id: operator.id });
      const permissions = await tx.permission.findMany({
        where: { key: { in: ["fiscal_documents:issue", "screen:patios:processo:nfse"] } },
        orderBy: { key: "asc" },
      });
      assert.equal(permissions.length, 2);
      const repository = new UserPermissionGrantRepository(tx);
      const grants = [];
      for (const permission of permissions) {
        grants.push(await repository.upsert({
          tenant_id: tenant.id,
          user_id: user.id,
          permission_id: permission.id,
          effect: "allow",
          starts_at: activeStart,
          expires_at: activeEnd,
          reason: "Liberação fiscal nominal",
          actor_user_id: user.id,
        }));
      }
      return { userId: user.id, permissions, grants };
    });

    const resolve = createPersistentAuthorizationResolver(client);
    const active = await resolve({ tenantId: tenant.id, userId: seeded.userId });
    assert.equal(active.permissions.includes("fiscal_documents:issue"), true);
    assert.equal(active.permissions.includes("screen:patios:processo:nfse"), true);

    await withRoleCatalogLock(client, async (tx) => {
      await setTenantRlsContext(tx, tenant.id);
      const action = seeded.permissions.find((permission) => permission.key === "fiscal_documents:issue")!;
      await new UserPermissionGrantRepository(tx).upsert({
        tenant_id: tenant.id,
        user_id: seeded.userId,
        permission_id: action.id,
        effect: "allow",
        starts_at: expiredStart,
        expires_at: expiredEnd,
        reason: "Liberação fiscal expirada",
        actor_user_id: seeded.userId,
      });
    });
    const expired = await resolve({ tenantId: tenant.id, userId: seeded.userId });
    assert.equal(expired.permissions.includes("fiscal_documents:issue"), false, "grant expirado não é efetivo");
    assert.equal(expired.permissions.includes("screen:patios:processo:nfse"), true);

    await withRoleCatalogLock(client, async (tx) => {
      await setTenantRlsContext(tx, tenant.id);
      const action = seeded.permissions.find((permission) => permission.key === "fiscal_documents:issue")!;
      await new UserPermissionGrantRepository(tx).upsert({
        tenant_id: tenant.id,
        user_id: seeded.userId,
        permission_id: action.id,
        effect: "allow",
        starts_at: activeStart,
        expires_at: activeEnd,
        reason: "Liberação fiscal nominal",
        actor_user_id: seeded.userId,
      });
      const screenGrant = seeded.grants.find((grant) => grant.permission.key === "screen:patios:processo:nfse")!;
      const revoked = await new UserPermissionGrantRepository(tx).revoke(screenGrant.id, tenant.id, seeded.userId, new Date());
      assert.equal(revoked.count, 1);
    });
    const revoked = await resolve({ tenantId: tenant.id, userId: seeded.userId });
    assert.equal(revoked.permissions.includes("fiscal_documents:issue"), true);
    assert.equal(revoked.permissions.includes("screen:patios:processo:nfse"), false, "grant revogado não é efetivo");

    await withRoleCatalogLock(client, async (tx) => {
      await setTenantRlsContext(tx, tenant.id);
      const screen = seeded.permissions.find((permission) => permission.key === "screen:patios:processo:nfse")!;
      const repository = new UserPermissionGrantRepository(tx);
      await repository.upsert({
        tenant_id: tenant.id,
        user_id: seeded.userId,
        permission_id: screen.id,
        effect: "allow",
        starts_at: activeStart,
        expires_at: activeEnd,
        reason: "Liberação fiscal nominal",
        actor_user_id: seeded.userId,
      });
      await repository.upsert({
        tenant_id: tenant.id,
        user_id: seeded.userId,
        permission_id: screen.id,
        effect: "deny",
        starts_at: activeStart,
        expires_at: null,
        reason: "Negação fiscal nominal",
        actor_user_id: seeded.userId,
      });
    });
    const denied = await resolve({ tenantId: tenant.id, userId: seeded.userId });
    assert.equal(denied.permissions.includes("fiscal_documents:issue"), true);
    assert.equal(denied.permissions.includes("screen:patios:processo:nfse"), false, "deny vigente prevalece");
    assert.deepEqual(denied.deniedPermissions, ["screen:patios:processo:nfse"]);
  });

  test("A8/T-06-db GET NFS-e: alcances persistidos distinguem pátio ausente sem ler ou gravar nota", async (t) => {
    const [
      { default: express },
      { attachAuthenticatedActor },
      { signAccessToken },
      { closeServer, createEphemeralRole, getBaseUrl },
      { withTenantRls },
      { PrismaFiscalDocumentRepository },
      { FiscalDocumentService },
      { PrismaFiscalOrgAuthorizer, PrismaFiscalYardAuthorizer, createDefaultFiscalService },
      { RlsPrismaProcessPartyRoleRepository },
      { createFiscalRouter },
    ] = await Promise.all([
      import("express"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("./helpers/auth-identity-fixture.js"),
      import("../src/database/rls.js"),
      import("../src/modules/fiscal/fiscal-document-prisma.repository.js"),
      import("../src/modules/fiscal/fiscal-document.service.js"),
      import("../src/modules/fiscal/fiscal.service.js"),
      import("../src/modules/parties/process-party-prisma.repository.js"),
      import("../src/modules/fiscal/fiscal.routes.js"),
    ]);
    const runtime = await createEphemeralRole(client, connectionString);
    const prismaGlobal = globalThis as { prisma?: typeof runtime.client };
    const previousPrisma = prismaGlobal.prisma;
    prismaGlobal.prisma = runtime.client;
    const tenantId = randomUUID();
    const yardId = randomUUID();
    const profileId = randomUUID();
    const own = { processId: randomUUID(), chargeId: randomUUID(), yardId };
    const noYard = { processId: randomUUID(), chargeId: randomUUID(), yardId: null };
    const actors = ["YARD", "ORGANIZATION"].map((scope) => {
      const userId = randomUUID();
      return { scope, userId, sessionId: randomUUID(), email: `nfse-scope-${userId}@example.invalid` };
    });
    const classificationId = randomUUID();
    const taxRuleId = randomUUID();
    const issuerId = randomUUID();
    const noteId = randomUUID();
    const actorId = actors[0]!.userId;
    const tenantFilter = { where: { tenant_id: tenantId } };
    const inTenant = <T>(operation: (tx: import("@prisma/client").Prisma.TransactionClient) => Promise<T>) =>
      withTenantRls(client, tenantId, operation);

    let server: import("node:http").Server | undefined;
    try {
      await client.tenant.create({
        data: { id: tenantId, name: "Escopo NFS-e", slug: `nfse-scope-${tenantId}`, modules: ["patios"] },
      });
      createdTenants.push(tenantId);
      // O gatilho de abertura preenche o retrato de regime a partir do perfil. A linha sem pátio
      // ainda está IN_REMOVAL, com identificação pendente e sem data de entrada.
      await inTenant(async (tx) => {
        await tx.yard.create({ data: { id: yardId, tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio próprio", address: "Rua de teste, 1" } });
        await tx.$executeRaw`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
          VALUES (${profileId}::uuid, ${tenantId}::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT')`;
        const finance = await tx.role.create({
          data: { tenant_id: tenantId, key: "finance", name: "Financeiro de teste", scope: "tenant" },
        });
        const permission = await tx.permission.findUniqueOrThrow({ where: { key: "fiscal_documents:read" } });
        for (const actor of actors) {
          await tx.user.create({ data: {
            id: actor.userId, tenant_id: tenantId, name: "Leitor fiscal", email: actor.email, status: "active",
          } });
          await tx.authSession.create({ data: {
            id: actor.sessionId, tenant_id: tenantId, user_id: actor.userId,
            refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
          } });
          await new UserRoleRepository(tx).assignRole({ tenant_id: tenantId, user_id: actor.userId, role_id: finance.id });
          await new UserPermissionGrantRepository(tx).upsert({
            tenant_id: tenantId, user_id: actor.userId, permission_id: permission.id, effect: "allow",
            starts_at: new Date(Date.now() - 60_000), expires_at: new Date(Date.now() + 3_600_000),
            reason: "Leitura fiscal para os dois alcances do ensaio", actor_user_id: actor.userId,
          });
          await tx.userAccessScope.create({ data: {
            tenant_id: tenantId, user_id: actor.userId, scope_type: actor.scope,
            yard_id: actor.scope === "YARD" ? yardId : null, created_by: actor.userId, updated_by: actor.userId,
          } });
        }

        for (const item of [own, noYard]) {
          const status = item.yardId ? "RELEASED" : "IN_REMOVAL";
          const enteredAt = item.yardId ? new Date() : null;
          await tx.$executeRaw`INSERT INTO impound_processes (
            id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
            status, entered_at, yard_id, removal_document_number, custody_seq_head
          ) VALUES (${item.processId}::uuid, ${tenantId}::uuid, ${profileId}::uuid,
            'Autoridade', true, 'Aguardando identificação', ${status}, ${enteredAt}, ${item.yardId}::uuid, ${item.processId}, 0)`;
          await tx.$executeRaw`INSERT INTO process_charges (
            id, tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency, settled_at
          ) VALUES (${item.chargeId}::uuid, ${tenantId}::uuid, ${item.processId}::uuid,
            'REMOVAL', 'Encargo sintético', 1, 100, 100, 'BRL', ${enteredAt})`;
        }

        await tx.$executeRaw`INSERT INTO fiscal_service_classifications (
          id, tenant_id, service_code, description, is_withheld, is_cte, status, approved_by, approved_at, created_by, updated_by
        ) VALUES (${classificationId}::uuid, ${tenantId}::uuid, '06.04', 'Serviço sintético', false, false,
          'ACTIVE', ${actorId}::uuid, now(), ${actorId}::uuid, ${actorId}::uuid)`;
        await tx.$executeRaw`INSERT INTO fiscal_tax_rules (
          id, tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status, approved_by, approved_at, created_by
        ) VALUES (${taxRuleId}::uuid, ${tenantId}::uuid, ${yardId}::uuid, 'YARD', 'MUNICIPAL', 'ISS',
          5, '1', 'ACTIVE', ${actorId}::uuid, now(), ${actorId}::uuid)`;
        await tx.$executeRaw`INSERT INTO tenant_fiscal_settings (
          id, tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by
        ) VALUES (${issuerId}::uuid, ${tenantId}::uuid, 'TENANT', '12345678000190', '3550308',
          'secret://synthetic', 'ACTIVE', ${actorId}::uuid, now(), ${actorId}::uuid)`;
        await tx.$executeRaw`INSERT INTO fiscal_documents (
          id, tenant_id, process_id, charge_id, yard_id, status, total_amount, recipient_role, recipient_snapshot,
          classification_id, tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id,
          payload_digest, dispatch_state, external_id, issued_at, created_by, updated_by
        ) VALUES (${noteId}::uuid, ${tenantId}::uuid, ${own.processId}::uuid, ${own.chargeId}::uuid,
          ${yardId}::uuid, 'CONFIRMED', 100, 'OWNER', '{}'::jsonb, ${classificationId}::uuid, ${taxRuleId}::uuid,
          ${issuerId}::uuid, '{}'::jsonb, ${actorId}::uuid, ${noteId}, repeat('d',64), 'DONE', ${noteId},
          now(), ${actorId}::uuid, ${actorId}::uuid)`;
      });

      const notes = new PrismaFiscalDocumentRepository(runtime.client);
      const fiscal = new FiscalDocumentService(
        notes, await createDefaultFiscalService(), new RlsPrismaProcessPartyRoleRepository(runtime.client),
        new PrismaFiscalYardAuthorizer(runtime.client), undefined, undefined, undefined,
        new PrismaFiscalOrgAuthorizer(runtime.client),
      );
      const readNote = t.mock.method(notes, "findByCharge");
      const app = express();
      app.use("/api/v1", attachAuthenticatedActor(), createFiscalRouter(
        undefined, async () => fiscal, createPersistentAuthorizationResolver(runtime.client),
      ));
      server = app.listen(0, "127.0.0.1");
      const baseUrl = await getBaseUrl(server);
      const [restricted, wholeOrg] = await Promise.all(actors.map((actor) => signAccessToken({
        user_id: actor.userId, tenant_id: tenantId, email: actor.email, roles: ["finance"], session_id: actor.sessionId,
      })));
      const get = async (token: string, item: { processId: string; chargeId: string }) => {
        const response = await fetch(`${baseUrl}/api/v1/impound-processes/${item.processId}/charges/${item.chargeId}/nfse`, {
          headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
        });
        return { status: response.status, body: await response.json() };
      };
      const snapshot = () => inTenant(async (tx) => ({
        documents: await tx.fiscalDocument.findMany({ ...tenantFilter, orderBy: { id: "asc" } }),
        events: await tx.fiscalDocumentEvent.count(tenantFilter),
        actions: await tx.fiscalDocumentAction.count(tenantFilter),
      }));
      const before = await snapshot();
      assert.deepEqual(before.documents.map(({ id }) => id), [noteId]);

      const missing = await get(restricted!, { ...noYard, processId: randomUUID() });
      assert.deepEqual([missing.status, missing.body.error?.reason], [404, "process_not_found"]);
      assert.deepEqual(await get(restricted!, noYard), missing);
      const whole = await get(wholeOrg!, noYard);
      assert.deepEqual([whole.status, whole.body.error?.reason], [422, "yard_required"]);
      assert.equal(readNote.mock.callCount(), 0, "as recusas precedem o leitor fiscal Prisma");
      assert.deepEqual(await snapshot(), before, "as recusas não alteram documentos, eventos nem ações fiscais");

      const existing = await get(restricted!, own);
      assert.equal(existing.status, 200, JSON.stringify(existing.body));
      assert.equal(existing.body.data.id, noteId);
      assert.deepEqual(readNote.mock.calls.map(({ arguments: args }) => args), [[tenantId, own.processId, own.chargeId]]);
    } finally {
      try {
        if (server) await closeServer(server);
        await inTenant(async (tx) => {
          await tx.auditLog.deleteMany(tenantFilter);
          await tx.fiscalDocument.deleteMany(tenantFilter);
          await tx.fiscalServiceClassification.deleteMany(tenantFilter);
          await tx.fiscalTaxRule.deleteMany(tenantFilter);
          await tx.tenantFiscalSetting.deleteMany(tenantFilter);
          await tx.processCharge.deleteMany(tenantFilter);
          await tx.impoundProcess.deleteMany(tenantFilter);
          await tx.userAccessScope.deleteMany(tenantFilter);
          await tx.authSession.deleteMany(tenantFilter);
          await tx.userRoleAssignment.deleteMany(tenantFilter);
          await tx.role.deleteMany({ where: { tenant_id: tenantId } });
          await tx.yard.deleteMany(tenantFilter);
          await tx.jurisdictionProfile.deleteMany(tenantFilter);
        });
      } finally {
        prismaGlobal.prisma = previousPrisma;
        await runtime.drop();
      }
    }
  });
}
