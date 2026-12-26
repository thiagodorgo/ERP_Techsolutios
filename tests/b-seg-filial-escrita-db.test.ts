// B-SEG-FILIAL-ESCRITA — fase executável da EMENDA FILIAL-R1-2112 (CA-06), no PostgreSQL 16 REAL, pelo app real
// (createApp no modo prisma) sobre o papel efêmero NOSUPERUSER NOBYPASSRLS, com token JWT da organização B.
//
//   T-FIL-DB-02 · o ator da organização B, com branches:create, branches:update e branches:read concedidas, recebe o
//                 mesmo 404 da filial desconhecida no PATCH da filial e do setor, no POST e no DELETE do logotipo, nas
//                 leituras da filial e nas duas portas genéricas (POST /attachments com entity_type branch e DELETE
//                 /attachments/:id); criar setor sob a filial de A dá a resposta do pai desconhecido; nenhuma linha
//                 nem arquivo novo; as 4 leituras de filial dão os mesmos corpos ao ator da organização A.
//
//   T-FIL-DB-01 · quem escreve DENTRO da organização (D-DONO-2212-RODADA-10, item 3), com login de verdade e perfil,
//                 permissão e alcance gravados no banco: a empresa inteira, a filial e o administrador da organização sem alcance gravado
//                 escrevem; quem só tem o pátio (administrador ou não), outra filial ou nada recebe a resposta da filial desconhecida, também na rota genérica de anexos,
//                 sem linha nem arquivo novo.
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

import { cleanupIdentityFixture, closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { entrar, novoUsuario, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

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

    // Banco só migrado (job sem seed): a própria suíte garante as três chaves, sem sobrescrever o que já existir.
    for (const key of ["branches:create", "branches:read", "branches:update"]) await ensurePermission(admin, key);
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
    seed.filialX = (await seeder.create(a.actor as never, { ...FILIAL_COMPLETA, name: "Filial X", code: `FX-${tag}` })).id;
    seed.setorS = (await seeder.create(a.actor as never, { name: "Setor S", code: `SS-${tag}`, kind: "SETOR", parent_branch_id: seed.filialX })).id;
    seed.filialZ = (await seeder.create(b.actor as never, { ...FILIAL_COMPLETA, name: "Filial Z", code: `FZ-${tag}` })).id;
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

  type Alcance = { readonly branch?: string; readonly yard?: string; readonly tudo?: true };

  test("T-FIL-DB-01 papel sem bypass: as 4 escritas e a porta genérica obedecem à cerca da filial, sem linha nem blob fora dela", async () => {
    const org = randomUUID();
    const tag = randomUUID().slice(0, 8);
    // O login com segundo fator gasta 3 das 30 tentativas que o app aceita por endereço: a cada 8 pessoas, outro app igual.
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    ]);
    const runtime = (globalThis as { prisma?: any }).prisma;
    const portas: Server[] = [];
    // `novoUsuario` e `entrar` só usam a conexão do administrador do cluster e o endereço do app.
    let arnes = { admin, baseUrl } as SessaoRealHarness;
    try {
      await admin.tenant.create({ data: { id: org, name: `Filial C ${tag}`, slug: `seg-filial-c-${tag}`, modules: ["master_data"] } });
      const permissoes = await admin.permission.findMany({ where: { key: { in: ["branches:create", "branches:read", "branches:update"] } } });
      for (const key of ["manager", "tenant_admin", "platform_admin", "super_admin"]) {
        const papel = await admin.role.create({ data: { tenant_id: org, key, name: `Papel ${key}`, scope: "tenant" } });
        for (const { id } of permissoes) await admin.rolePermission.create({ data: { role_id: papel.id, permission_id: id } });
      }
      const filial = async (name: string, extra: Record<string, unknown> = {}) =>
        (await admin.branch.create({ data: { tenant_id: org, name, code: `${name}-${tag}`, kind: "FILIAL", ...extra } })).id as string;
      const X = await filial("X");
      const Y = await filial("Y");
      const S = await filial("S", { kind: "SETOR", parent_branch_id: X });
      const patio = async (branch: string, name: string) =>
        (await admin.yard.create({ data: { tenant_id: org, branch_id: branch, name, address: "Rua Sintética, 1" } })).id as string;
      const patioX = await patio(X, "Pátio X");
      await patio(Y, "Pátio Y");

      const usuarios: Record<string, string> = {};
      const pessoa = async (nome: string, papel: string, alcances: readonly Alcance[], filialAntiga?: string): Promise<string> => {
        if (Object.keys(usuarios).length % 8 === 0) {
          const porta = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
          portas.push(porta);
          arnes = { admin, baseUrl: await getBaseUrl(porta) } as SessaoRealHarness;
        }
        const novo = await novoUsuario(arnes, org, `filial-${Object.keys(usuarios).length}`, papel);
        usuarios[nome] = novo.userId;
        if (filialAntiga) await admin.user.update({ where: { id: novo.userId }, data: { branch_id: filialAntiga } });
        for (const { branch, yard } of alcances) {
          await admin.userAccessScope.create({
            data: {
              tenant_id: org, user_id: novo.userId, created_by: novo.userId, updated_by: novo.userId,
              scope_type: branch ? "BRANCH" : yard ? "YARD" : "ORGANIZATION", ...(branch ? { branch_id: branch } : yard ? { yard_id: yard } : {}),
            },
          });
        }
        return (await entrar(arnes, { tenantId: org, email: novo.email, password: novo.password })).accessToken;
      };
      const escrevemEmX = {
        "gestor da empresa inteira": await pessoa("gestor da empresa inteira", "manager", [{ tudo: true }]),
        "gestor da filial X": await pessoa("gestor da filial X", "manager", [{ branch: X }]),
        "gestor com a filial antiga X, sem acesso gravado": await pessoa("filial antiga", "manager", [], X),
        "administrador": await pessoa("administrador", "tenant_admin", [{ tudo: true }]),
        "segundo administrador, sem acesso gravado": await pessoa("segundo administrador", "tenant_admin", []),
        "administrador com a filial antiga Y, sem acesso gravado": await pessoa("administrador da filial antiga", "tenant_admin", [], Y),
        "Admin da Plataforma com a empresa inteira": await pessoa("Admin da Plataforma", "platform_admin", [{ tudo: true }]),
      };
      const barradosEmX = {
        "gestor só do pátio de X": await pessoa("gestor do pátio X", "manager", [{ yard: patioX }]),
        "gestor da filial Y": await pessoa("gestor da filial Y", "manager", [{ branch: Y }]),
        "gestor da filial Y e do pátio de X": await pessoa("gestor de Y e pátio X", "manager", [{ branch: Y }, { yard: patioX }]),
        "gestor sem acesso nenhum": await pessoa("sem acesso", "manager", []),
        "administrador só com o pátio de X": await pessoa("administrador do pátio", "tenant_admin", [{ yard: patioX }]),
        "super administrador sem acesso gravado": await pessoa("super administrador", "super_admin", []),
      };
      const asDuas = await pessoa("filiais X e Y", "manager", [{ branch: X }, { branch: Y }]);

      const estado = async () => {
        const [linhas] = (await admin.$queryRawUnsafe(
          `SELECT (SELECT md5(string_agg(b::text, '|' ORDER BY id)) FROM branches b WHERE tenant_id = $1::uuid) AS filiais,
                  (SELECT md5(coalesce(string_agg(a::text, '|' ORDER BY id), '')) FROM attachments a WHERE tenant_id = $1::uuid) AS anexos`,
          org,
        )) as Array<Record<string, string>>;
        return { ...linhas, arquivos: countFiles(storageDir) };
      };
      const setor = (pai: string) => ({ name: "Setor novo", code: `N-${randomUUID().slice(0, 8)}`, kind: "SETOR", parent_branch_id: pai });
      const logoDe = async (id: string) => (await admin.branch.findUnique({ where: { id }, select: { logo_attachment_id: true } })).logo_attachment_id as string;
      const criaFilial = (token: string) => call(token, "POST", "/branches", { ...FILIAL_COMPLETA, name: "Filial nova", code: `F-${randomUUID().slice(0, 8)}` });

      // Todos os atos para uma pessoa de cada tipo; nas demais, o que as distingue. A regra por pessoa está inteira nos
      // testes em memória; aqui se prova a montagem de produção com o banco.
      const completas = new Set(["gestor da filial X", "segundo administrador, sem acesso gravado"]);
      const ondeEscreve = async (quem: string, token: string) => {
        if (!completas.has(quem)) {
          const editou = await call(token, "PATCH", `/branches/${X}`, { name: "Filial X" });
          return assert.equal(editou.status, 200, `${quem} edita a filial X: ${decoded(editou)}`);
        }
        for (const [onde, id] of [["filial X", X], ["setor S", S]] as const) {
          const editou = await call(token, "PATCH", `/branches/${id}`, { name: onde, kind: id === X ? "FILIAL" : "SETOR" });
          assert.equal(editou.status, 200, `${quem} edita ${onde}: ${decoded(editou)}`);
          const enviou = await call(token, "POST", `/branches/${id}/logo`, logoForm());
          assert.equal(enviou.status < 300, true, `${quem} envia o logotipo de ${onde}: ${decoded(enviou)}`);
          const apagou = await call(token, "DELETE", `/branches/${id}/logo`);
          assert.equal(apagou.status, 200, `${quem} apaga o logotipo de ${onde}: ${decoded(apagou)}`);
        }
        const generica = await call(token, "POST", "/attachments", logoForm(X));
        assert.equal(generica.status, 201, `${quem} anexa em X pela rota genérica: ${decoded(generica)}`);
        const retirou = await call(token, "DELETE", `/attachments/${JSON.parse(decoded(generica)).data.id}`);
        assert.equal(retirou.status < 300, true, `${quem} apaga o próprio anexo: ${decoded(retirou)}`);
        const criouSetor = await call(token, "POST", "/branches", setor(X));
        assert.equal(criouSetor.status, 201, `${quem} cria setor em X: ${decoded(criouSetor)}`);
      };
      for (const [quem, token] of Object.entries(escrevemEmX)) {
        await ondeEscreve(quem, token);
        const criou = await criaFilial(token);
        const restrito = quem.startsWith("gestor da filial X") || quem.startsWith("gestor com a filial antiga");
        assert.equal(criou.status, restrito ? 403 : 201, `${quem} cria filial: ${decoded(criou)}`);
        const emY = await call(token, "PATCH", `/branches/${Y}`, { name: "Y" });
        assert.equal(emY.status, restrito ? 404 : 200, `${quem} na filial Y: ${decoded(emY)}`);
      }

      const comLogo = await call(escrevemEmX["administrador"], "POST", `/branches/${X}/logo`, logoForm());
      assert.equal(comLogo.status < 300, true, decoded(comLogo));
      const logo = await logoDe(X);
      assert.ok(logo, "a filial X tem logotipo antes das recusas");

      const desconhecida = randomUUID();
      const daDesconhecida = new Map<string, Reply>(); // a mesma para todo gestor: medida com o primeiro
      const ondeNaoEscreve = async (quem: string, token: string) => {
        const antes = await estado();
        const pares: Array<[string, (id: string) => Promise<Reply>, number]> = [
          ["edita", (id) => call(token, "PATCH", `/branches/${id}`, { name: "Outro nome" }), 404],
          ["desativa", (id) => call(token, "PATCH", `/branches/${id}`, { status: "inactive" }), 404],
          ["envia o logotipo", (id) => call(token, "POST", `/branches/${id}/logo`, logoForm()), 404],
          ["apaga o logotipo", (id) => call(token, "DELETE", `/branches/${id}/logo`), 404],
          ["anexa pela rota genérica", (id) => call(token, "POST", "/attachments", logoForm(id)), 404],
          ["cria setor", (id) => call(token, "POST", "/branches", { ...setor(id), code: `FIXO-${tag}` }), 422],
        ];
        for (const [ato, fazer, status] of pares) {
          const recusa = await fazer(X);
          assert.equal(recusa.status, status, `${quem} ${ato}: ${decoded(recusa)}`);
          if (!daDesconhecida.has(ato)) daDesconhecida.set(ato, await fazer(desconhecida));
          assert.deepEqual(recusa, daDesconhecida.get(ato), `${quem} ${ato}: igual à filial desconhecida`);
        }
        const noSetor = await call(token, "PATCH", `/branches/${S}`, { name: "Outro setor" });
        assert.equal(noSetor.status, 404, `${quem} edita o setor S: ${decoded(noSetor)}`);
        const apagou = await call(token, "DELETE", `/attachments/${logo}`);
        assert.equal(apagou.status, 404, `${quem} apaga o logotipo pela rota genérica: ${decoded(apagou)}`);
        const criou = await criaFilial(token);
        assert.equal(criou.status, 403, `${quem} cria filial: ${decoded(criou)}`);
        assert.match(decoded(criou), /org_scope_forbidden/);
        assert.deepEqual(await estado(), antes, `${quem}: nenhuma linha nem arquivo mudou`);
        if (quem !== "gestor só do pátio de X") return;
        const leituras = [
          await call(token, "GET", "/branches"), await call(token, "GET", `/branches/${X}`),
          await call(token, "GET", `/branches/${X}/logo`), await call(token, "GET", `/branches/logo-by-yard/${patioX}`),
        ];
        assert.deepEqual(leituras.map(({ status }) => status), [200, 200, 200, 200], `${quem} continua vendo a filial e o logotipo`);
      };
      for (const [quem, token] of Object.entries(barradosEmX)) await ondeNaoEscreve(quem, token);

      // Mudar o setor de filial: a de antes e a de depois.
      const paraY = (token: string) => call(token, "PATCH", `/branches/${S}`, { parent_branch_id: Y });
      const soX = await paraY(escrevemEmX["gestor da filial X"]);
      assert.equal(soX.status, 422, decoded(soX));
      assert.deepEqual(soX, await call(escrevemEmX["gestor da filial X"], "PATCH", `/branches/${S}`, { parent_branch_id: randomUUID() }), "destino fora = destino desconhecido");
      assert.equal((await paraY(barradosEmX["gestor da filial Y"])).status, 404);
      assert.equal((await admin.branch.findUnique({ where: { id: S } })).parent_branch_id, X, "o setor não saiu de X");
      const viraFilial = await call(asDuas, "PATCH", `/branches/${S}`, { kind: "FILIAL", parent_branch_id: null });
      assert.equal(viraFilial.status, 403, decoded(viraFilial));
      const mudou = await paraY(asDuas);
      assert.equal(mudou.status, 200, decoded(mudou));
      await admin.branch.update({ where: { id: S }, data: { parent_branch_id: X } });

      // Alcance esvaziado não vira empresa inteira, e o perfil que vale é o do banco, não o do token. As sessões seguem abertas.
      await admin.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: { in: [usuarios["gestor da filial X"], usuarios["gestor da empresa inteira"], usuarios["Admin da Plataforma"]] } } });
      const perdeu = async (quem: string, token: string) => {
        const editou = await call(token, "PATCH", `/branches/${X}`, { name: "Outro nome" });
        assert.deepEqual(editou, daDesconhecida.get("edita"), `${quem} edita: ${decoded(editou)}`);
        const criou = await criaFilial(token);
        assert.equal(criou.status, 403, `${quem} cria filial: ${decoded(criou)}`);
      };
      await perdeu("gestor que perdeu a filial X", escrevemEmX["gestor da filial X"]);
      await perdeu("gestor que perdeu a empresa inteira", escrevemEmX["gestor da empresa inteira"]);
      await perdeu("Admin da Plataforma que perdeu a empresa inteira", escrevemEmX["Admin da Plataforma com a empresa inteira"]);
      const gestor = await admin.role.findFirst({ where: { tenant_id: org, key: "manager" } });
      await admin.userRoleAssignment.updateMany({ where: { tenant_id: org, user_id: usuarios["segundo administrador"] }, data: { role_id: gestor.id } });
      await perdeu("ex-administrador, com o token antigo", escrevemEmX["segundo administrador, sem acesso gravado"]);
    } finally {
      for (const porta of portas) await closeServer(porta);
      await admin.attachment.deleteMany({ where: { tenant_id: org } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: org } });
      await admin.yard.deleteMany({ where: { tenant_id: org } });
      await admin.user.updateMany({ where: { tenant_id: org }, data: { branch_id: null } });
      await admin.branch.deleteMany({ where: { tenant_id: org } });
      await cleanupIdentityFixture(admin, [org]);
      assert.equal(await admin.tenant.count({ where: { id: org } }), 0, "a organização do caso saiu do banco");
    }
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
