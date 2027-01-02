import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { verifyLetterCadastrosAttachmentMatrix } from "./helpers/letter-cadastros-attachment-matrix.js";

// O trabalho de banco roda no backend-postgres; os dados são exclusivos deste teste.
// A2 corte 1 (CA-09/CA-10/CA-11/CA-13): os casos T-ANX-DB-06/07/08/10 rodam como SUBTESTES deste, porque o
// papel efêmero e o servidor têm de seguir vivos — `src/database/prisma.ts` congela o cliente do primeiro
// teste do arquivo, e um segundo papel efêmero herdaria singletons apontando para o cliente já dropado.
test("T-ANX-DB-01 papel sem bypass: custódia e ofício de outro pátio ou organização tem o corpo do ausente no download e DELETE", async (t) => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessário");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  const tenants: Array<{ id: string; roleId: string }> = [];
  try {
    role = await createEphemeralRole(admin, process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL);
    const posture = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }, { RlsPrismaAttachmentRepository }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../src/modules/auth/index.js"),
      import("../src/modules/attachments/attachment-prisma.repository.js"),
    ]);
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    const base = await getBaseUrl(server);
    const one = async (sql: string, ...values: unknown[]) => (await admin.$queryRawUnsafe<Array<{ id: string }>>(`${sql} RETURNING id::text`, ...values))[0]!.id;
    const seed = async () => {
      const suffix = randomUUID();
      const tenant = await one("INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']::text[])", `anexo-${suffix}`);
      const roleId = await one("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'tenant_admin', 'Admin', 'tenant')", tenant);
      tenants.push({ id: tenant, roleId });
      const branch = await one("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', $2)", tenant, suffix);
      const yard = async (name: string) => one("INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Rua')", tenant, branch, name);
      const yardA = await yard("A"), yardB = await yard("B");
      const profile = await one("INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Convênio', 'PUBLIC_AGREEMENT')", tenant);
      const processId = await one("INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Teste', 'IN_CUSTODY', now())", tenant, profile, yardB);
      const processInScope = await one("INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Teste', 'IN_CUSTODY', now())", tenant, profile, yardA);
      const user = await admin.user.create({ data: { tenant_id: tenant, name: "Ator", email: `${suffix}@example.invalid` } });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenant, user_id: user.id, role_id: roleId } });
      await admin.userAccessScope.create({ data: { tenant_id: tenant, user_id: user.id, scope_type: "YARD", yard_id: yardA, created_by: user.id, updated_by: user.id } });
      const repository = new RlsPrismaAttachmentRepository(admin);
      const attachment = await repository.createAttachment({ tenantId: tenant, entityType: "custody_document", entityId: processId, fileUrl: "internal://fixture", status: "pending_review", metadata: {} });
      assert.ok(attachment);
      const reachable = await repository.createAttachment({ tenantId: tenant, entityType: "custody_document", entityId: processInScope, fileUrl: "internal://fixture", status: "pending_review", metadata: {} });
      assert.ok(reachable);
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenant, email: user.email, roles: ["tenant_admin"] });
      const letterFile = async (process: string) => {
        const letter = await one("INSERT INTO impound_received_documents (tenant_id, process_id, received_on, description) VALUES ($1::uuid, $2::uuid, '2026-11-02', 'Oficio')", tenant, process);
        const file = await repository.createAttachment({ tenantId: tenant, entityType: "impound_received_document", entityId: letter, fileUrl: "internal://fixture", status: "pending_review", metadata: {} });
        assert.ok(file);
        return file.id;
      };
      const outsideLetter = await letterFile(processId), reachableLetter = await letterFile(processInScope);
      return { tenant, user: user.id, attachment: attachment.id, reachable: reachable.id, outsideLetter, reachableLetter, token };
    };
    const a = await seed(), b = await seed();
    const permissions = await Promise.all(["impound:read", "impound:update", "impound:notify", "legacy_archive:read_people"].map((key) => ensurePermission(admin, key)));
    const grant = async (effect: "allow" | "deny") => {
      for (const permission of permissions) await admin.$executeRawUnsafe("INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, now() - interval '1 hour', now() + interval '1 day', 'Teste', $2::uuid, $2::uuid)", a.tenant, a.user, permission.id, effect);
    };
    const call = async (method: string, id: string) => {
      const response = await fetch(`${base}/api/v1/attachments/${id}${method === "GET" ? "/download" : ""}`, { method, headers: { authorization: `Bearer ${a.token}` } });
      return { status: response.status, body: await response.json() };
    };
    await grant("allow");
    assert.equal((await call("GET", a.reachable)).status, 409);
    assert.equal((await call("GET", a.reachableLetter)).status, 409, "o ofício do pátio do ator segue alcançável");
    for (const method of ["GET", "DELETE"]) {
      const absent = await call(method, randomUUID());
      assert.equal(absent.status, 404);
      assert.deepEqual(await call(method, a.attachment), absent);
      assert.deepEqual(await call(method, a.outsideLetter), absent);
      assert.deepEqual(await call(method, b.attachment), absent);
    }
    await grant("deny");
    assert.equal((await call("GET", a.reachable)).status, 403);
    for (const method of ["GET", "DELETE"]) {
      const absent = await call(method, randomUUID());
      assert.equal(absent.status, 404);
      assert.deepEqual(await call(method, a.attachment), absent);
      assert.deepEqual(await call(method, a.outsideLetter), absent);
      assert.deepEqual(await call(method, b.attachment), absent);
    }
    const remaining = await admin.attachment.count({ where: { id: { in: [a.attachment, a.outsideLetter, b.attachment] }, deleted_at: null, purge_requested_at: null } });
    assert.equal(remaining, 3);

    // ── A2 corte 1 · CA-09/CA-10/CA-11/CA-13 — o anexo segue o pátio do dono da ficha ──────────────────────
    const { PNG_BYTES } = await import("./helpers/upload-fixtures.js");
    const callAs = async (token: string, method: string, path: string, body?: FormData) => {
      const response = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body } : {}) });
      const text = await response.text();
      let parsed: unknown = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
      return { status: response.status, body: parsed };
    };
    const reasonOf = (reply: { body: unknown }) => (reply.body as { error?: { reason?: string } })?.error?.reason;
    const itemsOf = (reply: { body: unknown }) => ((reply.body as { items?: ReadonlyArray<{ id: string }> })?.items ?? []);
    const dataOf = (reply: { body: unknown }) => (reply.body as { data: { id: string } }).data;
    const uploadOf = (entityType: string, entityId: string, documentType?: string) => {
      const form = new FormData();
      form.set("entityType", entityType);
      form.set("entityId", entityId);
      if (documentType) form.set("documentType", documentType);
      form.set("file", new Blob([PNG_BYTES], { type: "image/png" }), "arquivo.png");
      return form;
    };
    const activeCount = async (entityId: string) =>
      (await admin.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM attachments WHERE entity_id = $1::uuid AND deleted_at IS NULL AND purge_requested_at IS NULL", entityId))[0]!.n;
    const grantTo = async (tenantId: string, userId: string, keys: readonly string[]) => {
      for (const key of keys) {
        const permission = await ensurePermission(admin, key);
        await admin.$executeRawUnsafe("INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 hour', now() + interval '1 day', 'Teste', $2::uuid, $2::uuid)", tenantId, userId, permission.id);
      }
    };

    // CA-09 (T-ANX-DB-06): listar e anexar também são portas do ofício — o download e o DELETE já estão no
    // T-ANX-DB-01. Vermelho-controle: M-ANX-09 (remover a chamada requireProcess ancorada segrecorte:F11).
    await t.test("T-ANX-DB-06 · CA-09: ofício de outro pátio é o ausente em listar, baixar, anexar e excluir; no próprio pátio nada muda", async () => {
      const d = await seed();
      await grantTo(d.tenant, d.user, ["impound:read", "impound:notify"]);
      const letterOf = async (attachmentId: string) =>
        (await admin.$queryRawUnsafe<Array<{ entity_id: string }>>("SELECT entity_id::text FROM attachments WHERE id = $1::uuid", attachmentId))[0]!.entity_id;
      const letterOut = await letterOf(d.outsideLetter);
      const letterIn = await letterOf(d.reachableLetter);
      const listPath = (entityId: string) => `/attachments?entityType=impound_received_document&entityId=${entityId}`;
      const absentList = await callAs(d.token, "GET", listPath(randomUUID()));
      assert.equal(absentList.status, 404);
      assert.deepEqual(await callAs(d.token, "GET", listPath(letterOut)), absentList);
      const absentUpload = await callAs(d.token, "POST", "/attachments", uploadOf("impound_received_document", randomUUID()));
      assert.equal(absentUpload.status, 404);
      assert.deepEqual(await callAs(d.token, "POST", "/attachments", uploadOf("impound_received_document", letterOut)), absentUpload);
      assert.equal(await activeCount(letterOut), 1, "nada foi anexado ao ofício de outro pátio");
      const absentDownload = await callAs(d.token, "GET", `/attachments/${randomUUID()}/download`);
      assert.equal(absentDownload.status, 404);
      assert.deepEqual(await callAs(d.token, "GET", `/attachments/${d.outsideLetter}/download`), absentDownload);
      const absentDelete = await callAs(d.token, "DELETE", `/attachments/${randomUUID()}`);
      assert.equal(absentDelete.status, 404);
      assert.deepEqual(await callAs(d.token, "DELETE", `/attachments/${d.outsideLetter}`), absentDelete);
      assert.equal(await admin.attachment.count({ where: { id: d.outsideLetter, deleted_at: null, purge_requested_at: null } }), 1, "a linha do ofício de outro pátio segue intacta");
      // No próprio pátio nada muda: lista, anexa, baixa o anexado e segue no gate do pendente.
      const listIn = await callAs(d.token, "GET", listPath(letterIn));
      assert.equal(listIn.status, 200);
      assert.equal(itemsOf(listIn).length, 1);
      const uploadIn = await callAs(d.token, "POST", "/attachments", uploadOf("impound_received_document", letterIn));
      assert.equal(uploadIn.status, 201, JSON.stringify(uploadIn.body));
      assert.equal(await activeCount(letterIn), 2);
      assert.equal((await callAs(d.token, "GET", `/attachments/${d.reachableLetter}/download`)).status, 409);
      assert.equal((await callAs(d.token, "GET", `/attachments/${dataOf(uploadIn).id}/download`)).status, 200);
      assert.equal((await callAs(d.token, "DELETE", `/attachments/${dataOf(uploadIn).id}`)).status, 204);
    });

    // Semente da parte da pessoa: ator restrito ao pátio A (tenant_admin COM linha gravada → restrito), ator da
    // organização inteira, ator sem alcance gravado e NÃO administrador (alcance vazio), e três alvos: de outro
    // pátio (invisível), do mesmo pátio (visível e gerenciável) e dos pátios A+B (visível, não gerenciável).
    // Nenhum usuário leva branch_id: a filial legada viraria alcance herdado e falsearia a medição.
    const seedPessoa = async () => {
      const suffix = randomUUID();
      const tenant = await one("INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']::text[])", `anexo-pessoa-${suffix}`);
      const roleAdmin = await one("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'tenant_admin', 'Admin', 'tenant')", tenant);
      tenants.push({ id: tenant, roleId: roleAdmin });
      const roleOperator = await one("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'operator', 'Operador', 'tenant')", tenant);
      const branch = await one("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', $2)", tenant, suffix);
      const yardA = await one("INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'A', 'Rua')", tenant, branch);
      const yardB = await one("INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'B', 'Rua')", tenant, branch);
      const person = async (label: string, roleId: string, scopes: ReadonlyArray<{ type: "YARD" | "ORGANIZATION"; yard?: string }>) => {
        const user = await admin.user.create({ data: { tenant_id: tenant, name: label, email: `${label}-${suffix}@example.invalid` } });
        await admin.userRoleAssignment.create({ data: { tenant_id: tenant, user_id: user.id, role_id: roleId } });
        for (const scope of scopes) {
          await admin.userAccessScope.create({ data: { tenant_id: tenant, user_id: user.id, scope_type: scope.type, yard_id: scope.yard ?? null, created_by: user.id, updated_by: user.id } });
        }
        return user;
      };
      const restrito = await person("restrito", roleAdmin, [{ type: "YARD", yard: yardA }]);
      const amplo = await person("amplo", roleAdmin, [{ type: "ORGANIZATION" }]);
      const semAlcance = await person("sem-alcance", roleOperator, []);
      const alvoFora = await person("alvo-fora", roleOperator, [{ type: "YARD", yard: yardB }]);
      const alvoDentro = await person("alvo-dentro", roleOperator, [{ type: "YARD", yard: yardA }]);
      const alvoAmplo = await person("alvo-amplo", roleOperator, [{ type: "YARD", yard: yardA }, { type: "YARD", yard: yardB }]);
      await grantTo(tenant, restrito.id, ["release:process", "users.manage"]);
      await grantTo(tenant, amplo.id, ["release:process", "users.manage"]);
      await grantTo(tenant, semAlcance.id, ["release:process"]);
      const identityRepository = new RlsPrismaAttachmentRepository(admin);
      const signatureOf = async (userId: string) => {
        const file = await identityRepository.createAttachment({ tenantId: tenant, entityType: "user_term_identity", entityId: userId, fileUrl: "internal://fixture", status: "pending_review", metadata: { documentType: "signature" } });
        assert.ok(file);
        return file.id;
      };
      return {
        restrito, amplo, semAlcance, alvoFora, alvoDentro, alvoAmplo,
        fileFora: await signatureOf(alvoFora.id),
        fileDentro: await signatureOf(alvoDentro.id),
        fileAmplo: await signatureOf(alvoAmplo.id),
        fileSelf: await signatureOf(semAlcance.id),
        tokenRestrito: await signAccessToken({ user_id: restrito.id, tenant_id: tenant, email: restrito.email, roles: ["tenant_admin"] }),
        tokenAmplo: await signAccessToken({ user_id: amplo.id, tenant_id: tenant, email: amplo.email, roles: ["tenant_admin"] }),
        tokenSemAlcance: await signAccessToken({ user_id: semAlcance.id, tenant_id: tenant, email: semAlcance.email, roles: ["operator"] }),
      };
    };
    const pessoas = await seedPessoa();

    // CA-10 (T-ANX-DB-07). Vermelho-controle: M-ANX-10 (canReadUserTarget → true no descriptor).
    await t.test("T-ANX-DB-07 · CA-10: assinatura de pessoa fora do alcance é o 404 do anexo ausente; no alcance, e a própria, lê", async () => {
      const listPath = (entityId: string) => `/attachments?entityType=user_term_identity&entityId=${entityId}`;
      const absentList = await callAs(pessoas.tokenRestrito, "GET", listPath(randomUUID()));
      assert.equal(absentList.status, 404);
      assert.deepEqual(await callAs(pessoas.tokenRestrito, "GET", listPath(pessoas.alvoFora.id)), absentList);
      const absentUpload = await callAs(pessoas.tokenRestrito, "POST", "/attachments", uploadOf("user_term_identity", randomUUID(), "signature"));
      assert.equal(absentUpload.status, 404);
      assert.deepEqual(await callAs(pessoas.tokenRestrito, "POST", "/attachments", uploadOf("user_term_identity", pessoas.alvoFora.id, "signature")), absentUpload);
      assert.equal(await activeCount(pessoas.alvoFora.id), 1, "nada foi gravado para a pessoa invisível");
      const absentDownload = await callAs(pessoas.tokenRestrito, "GET", `/attachments/${randomUUID()}/download`);
      assert.equal(absentDownload.status, 404);
      assert.deepEqual(await callAs(pessoas.tokenRestrito, "GET", `/attachments/${pessoas.fileFora}/download`), absentDownload);
      const absentDelete = await callAs(pessoas.tokenRestrito, "DELETE", `/attachments/${randomUUID()}`);
      assert.equal(absentDelete.status, 404);
      assert.deepEqual(await callAs(pessoas.tokenRestrito, "DELETE", `/attachments/${pessoas.fileFora}`), absentDelete);
      assert.equal(await admin.attachment.count({ where: { id: pessoas.fileFora, deleted_at: null, purge_requested_at: null } }), 1, "a linha da pessoa invisível segue intacta");
      // No alcance: a lista responde e o download do pendente prova a posse pelo gate (409, não 404).
      assert.equal((await callAs(pessoas.tokenRestrito, "GET", listPath(pessoas.alvoDentro.id))).status, 200);
      assert.equal((await callAs(pessoas.tokenRestrito, "GET", `/attachments/${pessoas.fileDentro}/download`)).status, 409);
      // Visível e não gerenciável ainda LÊ (o 403 é só da escrita, T-ANX-DB-08); a própria pessoa sempre se lê;
      // a organização inteira vê todos.
      assert.equal((await callAs(pessoas.tokenRestrito, "GET", listPath(pessoas.alvoAmplo.id))).status, 200);
      assert.equal((await callAs(pessoas.tokenRestrito, "GET", listPath(pessoas.restrito.id))).status, 200);
      assert.equal((await callAs(pessoas.tokenAmplo, "GET", listPath(pessoas.alvoFora.id))).status, 200);
    });

    // CA-11 (T-ANX-DB-08). Vermelho-controle: M-ANX-11 (canManageUserTarget → canReadUserTarget no assertWritable).
    await t.test("T-ANX-DB-08 · CA-11: gravar ou excluir — fora 404, visível não gerida 403, nada gravado; admin da organização grava", async () => {
      const gravarAmplo = await callAs(pessoas.tokenRestrito, "POST", "/attachments", uploadOf("user_term_identity", pessoas.alvoAmplo.id, "signature"));
      assert.deepEqual([gravarAmplo.status, reasonOf(gravarAmplo)], [403, "target_not_manageable"]);
      assert.equal(await activeCount(pessoas.alvoAmplo.id), 1, "nada gravado no 403");
      const excluirAmplo = await callAs(pessoas.tokenRestrito, "DELETE", `/attachments/${pessoas.fileAmplo}`);
      assert.deepEqual([excluirAmplo.status, reasonOf(excluirAmplo)], [403, "target_not_manageable"]);
      assert.equal(await admin.attachment.count({ where: { id: pessoas.fileAmplo, deleted_at: null, purge_requested_at: null } }), 1, "a linha segue intacta no 403");
      // A própria pessoa restrita lê a si mesma, mas quem grava é quem gere: 403, nada gravado.
      const gravarSelf = await callAs(pessoas.tokenRestrito, "POST", "/attachments", uploadOf("user_term_identity", pessoas.restrito.id, "signature"));
      assert.deepEqual([gravarSelf.status, reasonOf(gravarSelf)], [403, "target_not_manageable"]);
      assert.equal(await activeCount(pessoas.restrito.id), 0);
      // Pessoa de outro pátio: 404 também na escrita (o corpo do ausente está medido no T-ANX-DB-07).
      assert.equal((await callAs(pessoas.tokenRestrito, "POST", "/attachments", uploadOf("user_term_identity", pessoas.alvoFora.id, "signature"))).status, 404);
      assert.equal((await callAs(pessoas.tokenRestrito, "DELETE", `/attachments/${pessoas.fileFora}`)).status, 404);
      assert.equal(await activeCount(pessoas.alvoFora.id), 1);
      // Administrador da organização inteira grava e apaga para qualquer pessoa.
      const gravarAdmin = await callAs(pessoas.tokenAmplo, "POST", "/attachments", uploadOf("user_term_identity", pessoas.alvoFora.id, "signature"));
      assert.equal(gravarAdmin.status, 201, JSON.stringify(gravarAdmin.body));
      assert.equal(await activeCount(pessoas.alvoFora.id), 2);
      assert.equal((await callAs(pessoas.tokenAmplo, "DELETE", `/attachments/${dataOf(gravarAdmin).id}`)).status, 204);
      assert.equal(await activeCount(pessoas.alvoFora.id), 1);
    });

    // CA-13 (T-ANX-DB-10): não regressão — verde na base. A emissão de termos lista a imagem do PRÓPRIO ator
    // (resolveDefaultResponsibleAgentIdentity); ator sem alcance gravado e não administrador tem alcance vazio e
    // só se lê por isSamePerson. Vermelho-controle: M-ANX-13 (false no lugar da comparação da mesma pessoa).
    await t.test("T-ANX-DB-10 · CA-13: ator sem alcance gravado e não administrador lista a própria assinatura, como a emissão faz", async () => {
      const listPath = (entityId: string) => `/attachments?entityType=user_term_identity&entityId=${entityId}`;
      const propria = await callAs(pessoas.tokenSemAlcance, "GET", listPath(pessoas.semAlcance.id));
      assert.equal(propria.status, 200, JSON.stringify(propria.body));
      assert.deepEqual(itemsOf(propria).map((item) => item.id), [pessoas.fileSelf]);
      assert.equal((await callAs(pessoas.tokenSemAlcance, "GET", `/attachments/${pessoas.fileSelf}/download`)).status, 409);
      // Qualquer outra pessoa está fora do alcance vazio: o mesmo 404 do id sem cadastro.
      const absentList = await callAs(pessoas.tokenSemAlcance, "GET", listPath(randomUUID()));
      assert.equal(absentList.status, 404);
      assert.deepEqual(await callAs(pessoas.tokenSemAlcance, "GET", listPath(pessoas.alvoDentro.id)), absentList);
    });

    await t.test("T-ANX-DB-09/11 · fichas e anexos de selo e assinatura na filial", { timeout: 240_000 }, async () => {
      await verifyLetterCadastrosAttachmentMatrix(admin, base, signAccessToken, tenants);
    });
  } finally {
    if (server) await closeServer(server);
    for (const tenant of tenants) await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await sweepTenant(tx, tenant.id, [tenant.roleId]);
    }, { timeout: 60_000 });
    delete (globalThis as { prisma?: unknown }).prisma;
    await role?.drop();
    await admin.$disconnect();
  }
});
