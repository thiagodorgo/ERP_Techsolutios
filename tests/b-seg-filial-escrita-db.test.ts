// B-SEG-FILIAL-ESCRITA — fase executável da EMENDA FILIAL-R1-2112 (CA-06), no PostgreSQL 16 REAL, pelo app real
// (createApp no modo prisma) sobre o papel efêmero NOSUPERUSER NOBYPASSRLS, com token JWT da organização B.
//
//   T-FIL-DB-02 · o ator da organização B, com branches:create, branches:update e branches:read concedidas, recebe o
//                 mesmo 404 da filial desconhecida no PATCH da filial e do setor, no POST e no DELETE do logotipo, nas
//                 leituras da filial e nas duas portas genéricas (POST /attachments com entity_type branch e DELETE
//                 /attachments/:id); criar setor sob a filial de A dá a resposta do pai desconhecido; nenhuma linha
//                 nem arquivo novo; as 4 leituras de filial dão os mesmos corpos ao ator da organização A.
//
// As partes que definem QUEM escreve dentro da própria organização (CA-01 a CA-05 e CA-07) estão PARADAS até a
// resposta da pergunta P-SEG-FILIAL-QUEM-ESCREVE: nada aqui afirma nem muda essa regra.
//
// Mutação M-FIL-06b (plano, R1.4): tirar `tenant_id` do `findById` de branch-prisma.repository.ts. Sob o papel sem
// bypass o teste segue verde (a RLS é a segunda barreira); para ver o vermelho, roda-se o MESMO teste com o papel
// superusuário do arnês: `B_SEG_FILIAL_DB_PAPEL=superusuario`. Essa variável só existe para a prova da mutação; o
// padrão (e o CI) é o papel efêmero, e a postura do papel é afirmada nos dois casos.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;
const papelSuperusuario = process.env.B_SEG_FILIAL_DB_PAPEL === "superusuario";

type Reply = { readonly status: number; readonly type: string; readonly body: string };

function countFiles(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    total += statSync(full).isDirectory() ? countFiles(full) : 1;
  }
  return total;
}

// Limpeza no padrão aceito do repositório (tests/agents-mirror-guard.test.ts: "Teardown ESCOPADO ao
// diretório criado pelo próprio caso (mkdtempSync), jamais um alvo largo"): só remove o diretório que
// ESTE caso criou sob tmpdir() com o prefixo do caso — qualquer outro caminho (montado, largo ou
// inexistente) é recusado SEM apagar.
function removeScopedDir(dir: string, prefixo: string): void {
  const alvo = realpathSync(dir); // lança ENOENT se o caminho não existe — nada é apagado
  const base = `${realpathSync(tmpdir())}${path.sep}`;
  assert.ok(
    alvo.startsWith(base) && path.basename(alvo).startsWith(prefixo),
    `teardown recusado: "${dir}" não é um diretório criado por este caso sob tmpdir com o prefixo "${prefixo}"`,
  );
  rmSync(alvo, { recursive: true, force: true });
}

if (!connectionString) {
  test("B-SEG-FILIAL-ESCRITA · CA-06 no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  const storageDir = mkdtempSync(path.join(tmpdir(), "b-seg-filial-escrita-db-"));
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const seed = {} as {
    tenantA: string; tenantB: string; filialX: string; setorS: string; yardX: string; logoX: string; filialZ: string;
    tokenA: string; tokenB: string;
  };

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await admin?.$disconnect();
    removeScopedDir(storageDir, "b-seg-filial-escrita-db-");
  });

  const call = async (token: string, method: string, pathName: string, body?: Record<string, unknown> | FormData): Promise<Reply> => {
    const isForm = body instanceof FormData;
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (body !== undefined && !isForm) headers["content-type"] = "application/json";
    const response = await fetch(`${baseUrl}/api/v1${pathName}`, {
      method, headers, ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, type: response.headers.get("content-type") ?? "", body: bytes.toString("base64") };
  };
  const decoded = (reply: Reply) => Buffer.from(reply.body, "base64").toString("utf8");
  const logoForm = (entityId?: string) => {
    const form = new FormData();
    if (entityId) {
      form.set("entity_type", "branch");
      form.set("entity_id", entityId);
    }
    form.set("file", new Blob([Buffer.concat([PNG_BYTES, Buffer.from([0xd])])], { type: "image/png" }), "logo-novo.png");
    return form;
  };
  const readsOf = async (token: string): Promise<Reply[]> => [
    await call(token, "GET", "/branches"),
    await call(token, "GET", `/branches/${seed.filialX}`),
    await call(token, "GET", `/branches/${seed.filialX}/logo`),
    await call(token, "GET", `/branches/logo-by-yard/${seed.yardX}`),
  ];
  const counts = async () => {
    const branchesA = await admin.branch.findMany({ where: { tenant_id: seed.tenantA }, orderBy: { id: "asc" } });
    const [row] = (await admin.$queryRawUnsafe(
      "SELECT count(*)::int AS n, count(*) FILTER (WHERE deleted_at IS NULL)::int AS ativos FROM attachments WHERE tenant_id = ANY($1::uuid[])",
      [seed.tenantA, seed.tenantB],
    )) as Array<{ n: number; ativos: number }>;
    return { branchesA: JSON.stringify(branchesA), attachments: row!.n, ativos: row!.ativos, files: countFiles(storageDir) };
  };

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, organizações A e B, filial, setor, pátio e logotipo", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.CHECKLIST_STORAGE_PROVIDER = "local";
    process.env.CHECKLIST_STORAGE_LOCAL_DIR = storageDir;

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    const runtime = papelSuperusuario ? admin : role.client;
    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    if (papelSuperusuario) {
      assert.equal(posture!.rolsuper, true, "variante da prova M-FIL-06b: o app roda com o superusuário do arnês");
    } else {
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");
    }

    (globalThis as { prisma?: unknown }).prisma = runtime;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }, branches, attachments, attachmentRepo, branchRepo] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/branches/branch.service.js"),
      import("../src/modules/attachments/attachment.service.js"),
      import("../src/modules/attachments/attachment-prisma.repository.js"),
      import("../src/modules/branches/branch-prisma.repository.js"),
    ]);
    branches.resetBranchRuntimeForTests();
    attachments.resetAttachmentRuntimeForTests();
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    seed.tenantA = randomUUID();
    seed.tenantB = randomUUID();
    // A escrita de filial passa pelo portão de módulo (master_data); as duas organizações o têm, para que o 404 seja o da
    // organização, e não o 403 do módulo.
    await admin.tenant.create({ data: { id: seed.tenantA, name: `Filial A ${tag}`, slug: `seg-filial-a-${tag}`, modules: ["master_data"] } });
    await admin.tenant.create({ data: { id: seed.tenantB, name: `Filial B ${tag}`, slug: `seg-filial-b-${tag}`, modules: ["master_data"] } });

    const permissionRows = (await admin.$queryRawUnsafe(
      "SELECT id, key FROM permissions WHERE key = ANY($1::text[]) ORDER BY key",
      ["branches:create", "branches:read", "branches:update"],
    )) as Array<{ id: string; key: string }>;
    assert.deepEqual(permissionRows.map((row) => row.key), ["branches:create", "branches:read", "branches:update"], "as 3 chaves da filial existem no banco");

    // Autorização persistida real: papel da própria organização + concessões individuais das 3 chaves da filial.
    const newActor = async (tenantId: string, label: string) => {
      const email = `seg-filial-${label}-${tag}@example.test`;
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Filial ${label}`, email } });
      const [{ id: roleId }] = (await admin.$queryRawUnsafe(
        "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'manager', 'Gestor', 'tenant') RETURNING id",
        tenantId,
      )) as Array<{ id: string }>;
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: roleId } });
      for (const permission of permissionRows) {
        await admin.$executeRawUnsafe(
          `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 hour', now() + interval '1 day', 'Concessão do teste B-SEG-FILIAL CA-06', $2::uuid, $2::uuid)`,
          tenantId, user.id, permission.id,
        );
      }
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)",
        tenantId, user.id,
      );
      const actor = { tenantId, userId: user.id, roles: ["manager"], permissions: ["branches:create", "branches:read", "branches:update"] };
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: ["manager"] });
      return { actor, token };
    };
    const a = await newActor(seed.tenantA, "a");
    const b = await newActor(seed.tenantB, "b");
    seed.tokenA = a.token;
    seed.tokenB = b.token;

    // Semeadura pela conexão privilegiada; o que se julga vai pelo app no papel sem bypass.
    const seedBranchRepo = new branchRepo.RlsPrismaBranchRepository(admin);
    const attachmentSeeder = new attachments.AttachmentService(new attachmentRepo.RlsPrismaAttachmentRepository(admin), {
      entityTypes: () => ["branch"],
      descriptorFor: (kind: string) => kind === "branch" ? {
        permRead: "branches:read", permCreate: "branches:update", permUpdate: "branches:update",
        get: async (actor: { tenantId: string }, id: string) => seedBranchRepo.findById(actor.tenantId, id),
      } : undefined,
    } as never);
    const seeder = new branches.BranchService(seedBranchRepo, async () => attachmentSeeder);
    seed.filialX = (await seeder.create(a.actor as never, { name: "Filial X", code: `FX-${tag}` })).id;
    seed.setorS = (await seeder.create(a.actor as never, { name: "Setor S", code: `SS-${tag}`, kind: "SETOR", parent_branch_id: seed.filialX })).id;
    seed.filialZ = (await seeder.create(b.actor as never, { name: "Filial Z", code: `FZ-${tag}` })).id;
    seed.yardX = (await admin.yard.create({ data: { tenant_id: seed.tenantA, branch_id: seed.filialX, name: "Pátio X", address: "Rua Sintética, 1" } })).id;
    const logo = await seeder.uploadLogo(a.actor as never, seed.filialX, {
      entityType: "", entityId: "", file: uploadFile(Buffer.concat([PNG_BYTES, Buffer.from([0xc])]), "logo-x.png", "image/png"),
    } as never);
    seed.logoX = logo.attachment.id;
  });

  test("T-FIL-DB-02 papel sem bypass: outra organização dá 404 e as 4 leituras de filial não mudam", async () => {
    const readsBefore = await readsOf(seed.tokenA);
    assert.deepEqual(readsBefore.map((reply) => reply.status), [200, 200, 200, 200], `as 4 leituras do ator de A: ${readsBefore.map(decoded).join(" | ").slice(0, 400)}`);
    const before = await counts();
    assert.equal(before.ativos, 1, "o logotipo da filial X está gravado");
    assert.ok(before.files >= 1, "o arquivo do logotipo está no armazenamento do teste");

    // Controle positivo: o ator de B tem as chaves e escreve na filial da própria organização.
    const own = await call(seed.tokenB, "PATCH", `/branches/${seed.filialZ}`, { name: "Filial Z renomeada" });
    assert.equal(own.status, 200, `controle positivo na filial Z: ${decoded(own)}`);

    const unknown = randomUUID();
    const pares: Array<[string, Reply, Reply]> = [
      ["PATCH /branches/:id", await call(seed.tokenB, "PATCH", `/branches/${seed.filialX}`, { name: "Renomeada por B" }), await call(seed.tokenB, "PATCH", `/branches/${unknown}`, { name: "Renomeada por B" })],
      ["PATCH /branches/:id (setor)", await call(seed.tokenB, "PATCH", `/branches/${seed.setorS}`, { name: "Renomeado por B" }), await call(seed.tokenB, "PATCH", `/branches/${unknown}`, { name: "Renomeado por B" })],
      ["POST /branches/:id/logo", await call(seed.tokenB, "POST", `/branches/${seed.filialX}/logo`, logoForm()), await call(seed.tokenB, "POST", `/branches/${unknown}/logo`, logoForm())],
      ["DELETE /branches/:id/logo", await call(seed.tokenB, "DELETE", `/branches/${seed.filialX}/logo`), await call(seed.tokenB, "DELETE", `/branches/${unknown}/logo`)],
      ["POST /attachments branch", await call(seed.tokenB, "POST", "/attachments", logoForm(seed.filialX)), await call(seed.tokenB, "POST", "/attachments", logoForm(unknown))],
      ["DELETE /attachments/:id", await call(seed.tokenB, "DELETE", `/attachments/${seed.logoX}`), await call(seed.tokenB, "DELETE", `/attachments/${randomUUID()}`)],
      ["GET /branches/:id", await call(seed.tokenB, "GET", `/branches/${seed.filialX}`), await call(seed.tokenB, "GET", `/branches/${unknown}`)],
      ["GET /branches/:id/logo", await call(seed.tokenB, "GET", `/branches/${seed.filialX}/logo`), await call(seed.tokenB, "GET", `/branches/${unknown}/logo`)],
      ["GET /branches/logo-by-yard/:yardId", await call(seed.tokenB, "GET", `/branches/logo-by-yard/${seed.yardX}`), await call(seed.tokenB, "GET", `/branches/logo-by-yard/${unknown}`)],
    ];
    for (const [rota, alheia, desconhecida] of pares) {
      assert.equal(alheia.status, 404, `${rota}: ${decoded(alheia)}`);
      assert.deepEqual(alheia, desconhecida, `${rota}: mesma resposta da filial desconhecida`);
    }

    // Criar setor sob a filial X da organização A: a resposta do pai desconhecido, sem linha nova.
    const setorAlheio = await call(seed.tokenB, "POST", "/branches", { name: "Setor de B", code: "SB-1", kind: "SETOR", parent_branch_id: seed.filialX });
    const setorDesconhecido = await call(seed.tokenB, "POST", "/branches", { name: "Setor de B", code: "SB-1", kind: "SETOR", parent_branch_id: unknown });
    assert.equal(setorAlheio.status >= 400 && setorAlheio.status < 500, true, `criar setor sob X é recusado: ${decoded(setorAlheio)}`);
    assert.deepEqual(setorAlheio, setorDesconhecido, "criar setor sob X = pai desconhecido");

    // A listagem de B não traz nada da organização A.
    const listaB = decoded(await call(seed.tokenB, "GET", "/branches"));
    assert.equal(listaB.includes(seed.filialX) || listaB.includes(seed.setorS), false, "a listagem de B não traz filial de A");

    const afterCounts = await counts();
    assert.equal(afterCounts.branchesA, before.branchesA, "nenhuma filial da organização A mudou nem nasceu");
    assert.equal(afterCounts.attachments, before.attachments, "nenhuma linha de anexo nova");
    assert.equal(afterCounts.ativos, before.ativos, "nenhum anexo apagado");
    assert.equal(afterCounts.files, before.files, "nenhum arquivo novo nem apagado");
    assert.deepEqual(await readsOf(seed.tokenA), readsBefore, "as 4 leituras do ator da organização A não mudaram");
  });

  // Teardown de banco (B-GRV-TESTES-1040): o teste apaga no fim TODAS as organizações que semeia —
  // contagem SQL antes e depois nas 9 tabelas semeadas (tenants, users, roles, user_role_assignments,
  // user_permission_grants, user_access_scopes, branches, yards, attachments) mais audit_logs, que o
  // app real grava durante os casos — resíduo zero. Ordem segura de FK (exemplares do repositório:
  // tests/branch-logo-org-member-db.test.ts e tests/b-grave-hier-atribui-admin-db.test.ts).
  const residue = async (): Promise<number> => {
    const [row] = (await admin.$queryRawUnsafe(
      `SELECT (
         (SELECT count(*) FROM tenants WHERE id = ANY($1::uuid[])) +
         (SELECT count(*) FROM users WHERE tenant_id = ANY($1::uuid[])) +
         (SELECT count(*) FROM roles WHERE tenant_id = ANY($1::uuid[])) +
         (SELECT count(*) FROM user_role_assignments WHERE tenant_id = ANY($1::uuid[])) +
         (SELECT count(*) FROM user_permission_grants WHERE tenant_id = ANY($1::uuid[])) +
         (SELECT count(*) FROM user_access_scopes WHERE tenant_id = ANY($1::uuid[])) +
         (SELECT count(*) FROM branches WHERE tenant_id = ANY($1::uuid[])) +
         (SELECT count(*) FROM yards WHERE tenant_id = ANY($1::uuid[])) +
         (SELECT count(*) FROM attachments WHERE tenant_id = ANY($1::uuid[])) +
         (SELECT count(*) FROM audit_logs WHERE tenant_id = ANY($1::uuid[]))
       )::int AS n`,
      [[seed.tenantA, seed.tenantB]],
    )) as Array<{ n: number }>;
    return row!.n;
  };

  test("teardown: as organizações semeadas são apagadas no fim, com resíduo SQL zero", async () => {
    const ORGS = [seed.tenantA, seed.tenantB];
    const antes = await residue();
    assert.ok(antes >= 21, `o resíduo semeado existe antes do teardown (antes=${antes}, esperado ≥21)`);
    await admin.auditLog.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.attachment.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.userPermissionGrant.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.userRoleAssignment.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.role.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.user.deleteMany({ where: { tenant_id: { in: ORGS } } });
    await admin.tenant.deleteMany({ where: { id: { in: ORGS } } });
    const depois = await residue();
    assert.equal(depois, 0, `resíduo zero: ${antes} linhas antes do teardown, ${depois} depois`);
  });
}

// Sonda do conserto de limpeza (B-GRV-TESTES-1040): removeScopedDir é a forma aceita pelo repositório
// (tests/agents-mirror-guard.test.ts: "Teardown ESCOPADO ao diretório criado pelo próprio caso
// (mkdtempSync), jamais um alvo largo"). Sem o conserto, removeScopedDir não existe e esta sonda fica
// VERMELHA; com ele, fica VERDE provando que caminho montado, alvo largo e prefixo alheio são recusados
// SEM apagar, e só o diretório do próprio caso é removido. Não precisa de banco — roda sempre.
test("sonda: limpeza escopada recusa caminho montado, alvo largo e prefixo alheio, e apaga só o dir do caso", () => {
  const PREFIXO = "b-seg-filial-escrita-db-";

  // (a) caminho montado em variável que não existe → recusado SEM apagar nada (lança ENOENT).
  const paiDaSonda = mkdtempSync(path.join(tmpdir(), "sonda-montado-db-"));
  const montado = path.join(paiDaSonda, "fantasma", "sub");
  assert.throws(() => removeScopedDir(montado, PREFIXO), /ENOENT/, "caminho montado inexistente é recusado");
  assert.ok(existsSync(paiDaSonda), "a recusa não apaga o diretório pai");
  removeScopedDir(paiDaSonda, "sonda-montado-db-");

  // (b) alvo largo: o próprio tmpdir() → recusado.
  assert.throws(() => removeScopedDir(tmpdir(), PREFIXO), /teardown recusado/, "tmpdir inteiro é alvo largo");

  // (c) diretório real de OUTRO prefixo → recusado, continua de pé.
  const alheio = mkdtempSync(path.join(tmpdir(), "sonda-outro-db-"));
  assert.throws(() => removeScopedDir(alheio, PREFIXO), /teardown recusado/, "prefixo alheio é recusado");
  assert.ok(existsSync(alheio), "o diretório de outro prefixo não foi apagado");
  removeScopedDir(alheio, "sonda-outro-db-");

  // (d) diretório criado pelo próprio caso, com o prefixo do caso → apagado.
  const proprio = mkdtempSync(path.join(tmpdir(), `${PREFIXO}sonda-`));
  writeFileSync(path.join(proprio, "arquivo.txt"), "conteúdo da sonda");
  removeScopedDir(proprio, PREFIXO);
  assert.equal(existsSync(proprio), false, "o dir do próprio caso com o prefixo do caso é apagado");
});
