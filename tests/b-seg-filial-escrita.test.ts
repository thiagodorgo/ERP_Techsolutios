// B-SEG-FILIAL-ESCRITA — fase executável da EMENDA FILIAL-R1-2112 (CA-06): outra organização não escreve nem lê a
// filial, em memória, pelo app real (createApp no modo memória).
//
//   T-FIL-06 · o ator da organização B, com branches:create e branches:update, recebe o mesmo 404 da filial
//              desconhecida no PATCH da filial, no POST e no DELETE do logotipo, nas leituras da filial e nas duas
//              portas genéricas (POST /attachments com entity_type branch e DELETE /attachments/:id); a criação de
//              setor com pai da organização A dá a resposta do pai desconhecido; nenhuma filial, anexo ou arquivo
//              novo; as 4 leituras de filial dão os mesmos corpos para o ator da organização A antes e depois.
//
// Quem escreve DENTRO da própria organização (D-DONO-2212-RODADA-10, item 3), com o leitor de alcance em memória:
//   T-FIL-01 · quem só tem o pátio, outra filial, equipe ou nada recebe o 404 da filial desconhecida ao editar e ao
//              trocar ou apagar o logotipo, sem chamar o armazenamento;
//   T-FIL-02 · empresa inteira, a filial e o administrador da organização sem alcance gravado escrevem na filial e no que pende dela;
//   T-FIL-03 · filial nova só com a empresa inteira; setor e unidade só com a filial dona;
//   T-FIL-04 · mudar de filial exige a de antes e a de depois; virar filial é criar filial.
// Mata a mutação M-FIL-06 (branch.repository.ts, findById sem a organização).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

const storageDir = mkdtempSync(path.join(tmpdir(), "b-seg-filial-escrita-"));
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.CHECKLIST_STORAGE_PROVIDER = "local";
process.env.CHECKLIST_STORAGE_LOCAL_DIR = storageDir;

const ORG_A = "00000000-0000-4000-8000-0000000fa106";
const ORG_B = "00000000-0000-4000-8000-0000000fb106";

type Reply = { readonly status: number; readonly type: string; readonly body: string };

type Fixture = {
  readonly baseUrl: string;
  readonly users: ReadonlyMap<string, User>;
  readonly filialX: string;
  readonly setorS: string;
  readonly yardX: string;
  readonly logoX: string;
  readonly filialZ: string;
  readonly counts: () => Promise<{ branchesA: string; attachments: number; files: number }>;
};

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

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, branches, attachments] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/attachments/attachment.service.js"),
  ]);
  branches.resetBranchRuntimeForTests();
  attachments.resetAttachmentRuntimeForTests();
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenants: Tenant[] = [ORG_A, ORG_B].map((id, index) => store.saveTenant({
    id, name: `Organização fictícia ${"AB"[index]}`, status: "active", modules: ["dashboard", "patios", "master_data"], createdAt: new Date("2026-01-01T00:00:00.000Z"),
  }));
  const users = new Map<string, User>();
  for (const tenant of tenants) {
    for (const role of ["tenant_admin", "manager"] as const) {
      users.set(`${tenant.id}:${role}`, core.createUser({
        tenantId: tenant.id, name: `Teste ${role}`, email: `${role}-${tenant.id.slice(-4)}@example.test`, roles: [role] as Role[],
      }));
    }
  }
  const service = branches.createMemoryBranchService();
  const actorOf = (tenantId: string) =>
    ({ tenantId, userId: users.get(`${tenantId}:manager`)!.id, roles: ["manager"], permissions: ROLE_PERMISSIONS.manager }) as never;
  const filialX = await service.create(actorOf(ORG_A), { ...FILIAL_COMPLETA, name: "Filial X", code: "FX" });
  const setorS = await service.create(actorOf(ORG_A), { name: "Setor S", code: "SS", kind: "SETOR", parent_branch_id: filialX.id });
  const logo = await service.uploadLogo(actorOf(ORG_A), filialX.id, {
    entityType: "", entityId: "", file: uploadFile(Buffer.concat([PNG_BYTES, Buffer.from([0xa])]), "logo-x.png", "image/png"),
  } as never);
  const filialZ = await service.create(actorOf(ORG_B), { ...FILIAL_COMPLETA, name: "Filial Z", code: "FZ" });
  const yardX = randomUUID();
  branches.getMemoryBranchRepositoryForTests().registerYardForTests(ORG_A, yardX, filialX.id);

  const repo = branches.getMemoryBranchRepositoryForTests();
  const attachmentRepo = attachments.getMemoryAttachmentRepositoryForTests() as unknown as { attachments: Map<string, unknown> };
  const counts = async () => ({
    branchesA: JSON.stringify((await repo.list({ tenantId: ORG_A, limit: 100, offset: 0 })).items),
    attachments: attachmentRepo.attachments.size,
    files: countFiles(storageDir),
  });

  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  try {
    await run({
      baseUrl: `http://127.0.0.1:${address.port}`, users, filialX: filialX.id, setorS: setorS.id, yardX,
      logoX: logo.attachment.id, filialZ: filialZ.id, counts,
    });
  } finally {
    await close(server);
    branches.resetBranchRuntimeForTests();
    attachments.resetAttachmentRuntimeForTests();
  }
}

async function headers(f: Fixture, tenantId: string, role: "tenant_admin" | "manager"): Promise<Record<string, string>> {
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const user = f.users.get(`${tenantId}:${role}`)!;
  const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [role] });
  return { authorization: `Bearer ${token}` };
}

async function call(f: Fixture, h: Record<string, string>, method: string, pathName: string, body?: Record<string, unknown> | FormData): Promise<Reply> {
  const isForm = body instanceof FormData;
  const response = await fetch(`${f.baseUrl}/api/v1${pathName}`, {
    method,
    headers: isForm || body === undefined ? h : { ...h, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, type: response.headers.get("content-type") ?? "", body: bytes.toString("base64") };
}

function logoForm(entityId?: string): FormData {
  const form = new FormData();
  if (entityId) {
    form.set("entity_type", "branch");
    form.set("entity_id", entityId);
  }
  form.set("file", new Blob([Buffer.concat([PNG_BYTES, Buffer.from([0xb])])], { type: "image/png" }), "logo-novo.png");
  return form;
}

async function readsOf(f: Fixture, h: Record<string, string>): Promise<Reply[]> {
  return [
    await call(f, h, "GET", "/branches"),
    await call(f, h, "GET", `/branches/${f.filialX}`),
    await call(f, h, "GET", `/branches/${f.filialX}/logo`),
    await call(f, h, "GET", `/branches/logo-by-yard/${f.yardX}`),
  ];
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

function decoded(reply: Reply): string {
  return Buffer.from(reply.body, "base64").toString("utf8");
}

test("T-FIL-06 outra organização recebe 404 em toda escrita de filial e nas portas genéricas, em memória", async () => {
  try {
    await withFixture(async (f) => {
      const ownA = await headers(f, ORG_A, "manager");
      const readsBefore = await readsOf(f, ownA);
      assert.deepEqual(readsBefore.map((reply) => reply.status), [200, 200, 200, 200], "as 4 leituras do ator da organização A");
      const before = await f.counts();
      assert.equal(before.attachments, 1, "o logotipo da filial X foi gravado");
      assert.ok(before.files >= 1, "o arquivo do logotipo está no armazenamento do teste");

      for (const role of ["tenant_admin", "manager"] as const) {
        const b = await headers(f, ORG_B, role);
        const unknown = randomUUID();

        // Controle positivo: o ator de B tem as chaves e escreve na filial da própria organização.
        const own = await call(f, b, "PATCH", `/branches/${f.filialZ}`, { name: `Filial Z ${role}` });
        assert.equal(own.status, 200, `${role}: controle positivo na filial Z (${decoded(own)})`);

        const pares: Array<[string, Reply, Reply]> = [
          ["PATCH /branches/:id", await call(f, b, "PATCH", `/branches/${f.filialX}`, { name: "Renomeada por B" }), await call(f, b, "PATCH", `/branches/${unknown}`, { name: "Renomeada por B" })],
          ["PATCH /branches/:id (setor)", await call(f, b, "PATCH", `/branches/${f.setorS}`, { name: "Renomeado por B" }), await call(f, b, "PATCH", `/branches/${unknown}`, { name: "Renomeado por B" })],
          ["POST /branches/:id/logo", await call(f, b, "POST", `/branches/${f.filialX}/logo`, logoForm()), await call(f, b, "POST", `/branches/${unknown}/logo`, logoForm())],
          ["DELETE /branches/:id/logo", await call(f, b, "DELETE", `/branches/${f.filialX}/logo`), await call(f, b, "DELETE", `/branches/${unknown}/logo`)],
          ["POST /attachments branch", await call(f, b, "POST", "/attachments", logoForm(f.filialX)), await call(f, b, "POST", "/attachments", logoForm(unknown))],
          ["DELETE /attachments/:id", await call(f, b, "DELETE", `/attachments/${f.logoX}`), await call(f, b, "DELETE", `/attachments/${randomUUID()}`)],
          ["GET /branches/:id", await call(f, b, "GET", `/branches/${f.filialX}`), await call(f, b, "GET", `/branches/${unknown}`)],
          ["GET /branches/:id/logo", await call(f, b, "GET", `/branches/${f.filialX}/logo`), await call(f, b, "GET", `/branches/${unknown}/logo`)],
          ["GET /branches/logo-by-yard/:yardId", await call(f, b, "GET", `/branches/logo-by-yard/${f.yardX}`), await call(f, b, "GET", `/branches/logo-by-yard/${unknown}`)],
        ];
        for (const [rota, alheia, desconhecida] of pares) {
          assert.equal(alheia.status, 404, `${role} · ${rota}: ${decoded(alheia)}`);
          assert.deepEqual(alheia, desconhecida, `${role} · ${rota}: mesma resposta da filial desconhecida`);
        }

        // Criar setor sob a filial X da organização A: a resposta do pai desconhecido.
        const setorAlheio = await call(f, b, "POST", "/branches", { name: "Setor de B", code: `SB${role.length}`, kind: "SETOR", parent_branch_id: f.filialX });
        const setorDesconhecido = await call(f, b, "POST", "/branches", { name: "Setor de B", code: `SB${role.length}`, kind: "SETOR", parent_branch_id: unknown });
        assert.equal(setorAlheio.status >= 400 && setorAlheio.status < 500, true, `${role}: criar setor sob X é recusado (${decoded(setorAlheio)})`);
        assert.deepEqual(setorAlheio, setorDesconhecido, `${role}: criar setor sob X = pai desconhecido`);

        // A listagem de B não traz nada da organização A.
        const listaB = decoded(await call(f, b, "GET", "/branches"));
        assert.equal(listaB.includes(f.filialX) || listaB.includes(f.setorS), false, `${role}: a listagem de B não traz filial de A`);
      }

      const after = await f.counts();
      assert.equal(after.branchesA, before.branchesA, "nenhuma filial da organização A mudou nem nasceu");
      assert.equal(after.attachments, before.attachments, "nenhum anexo novo nem apagado");
      assert.equal(after.files, before.files, "nenhum arquivo novo nem apagado");
      assert.deepEqual(await readsOf(f, ownA), readsBefore, "as 4 leituras do ator da organização A não mudaram");
    });
  } finally {
    removeScopedDir(storageDir, "b-seg-filial-escrita-");
  }
});

// Sonda do conserto de limpeza (B-GRV-TESTES-1040): removeScopedDir é a forma aceita pelo repositório
// (tests/agents-mirror-guard.test.ts: "Teardown ESCOPADO ao diretório criado pelo próprio caso
// (mkdtempSync), jamais um alvo largo"). Sem o conserto, removeScopedDir não existe e esta sonda fica
// VERMELHA; com ele, fica VERDE provando que caminho montado, alvo largo e prefixo alheio são recusados
// SEM apagar, e só o diretório do próprio caso é removido.
test("sonda: limpeza escopada recusa caminho montado, alvo largo e prefixo alheio, e apaga só o dir do caso", () => {
  const PREFIXO = "b-seg-filial-escrita-";

  // (a) caminho montado em variável que não existe → recusado SEM apagar nada (lança ENOENT).
  const paiDaSonda = mkdtempSync(path.join(tmpdir(), "sonda-montado-"));
  const montado = path.join(paiDaSonda, "fantasma", "sub");
  assert.throws(() => removeScopedDir(montado, PREFIXO), /ENOENT/, "caminho montado inexistente é recusado");
  assert.ok(existsSync(paiDaSonda), "a recusa não apaga o diretório pai");
  removeScopedDir(paiDaSonda, "sonda-montado-");

  // (b) alvo largo: o próprio tmpdir() → recusado.
  assert.throws(() => removeScopedDir(tmpdir(), PREFIXO), /teardown recusado/, "tmpdir inteiro é alvo largo");

  // (c) diretório real de OUTRO prefixo → recusado, continua de pé.
  const alheio = mkdtempSync(path.join(tmpdir(), "sonda-outro-"));
  assert.throws(() => removeScopedDir(alheio, PREFIXO), /teardown recusado/, "prefixo alheio é recusado");
  assert.ok(existsSync(alheio), "o diretório de outro prefixo não foi apagado");
  removeScopedDir(alheio, "sonda-outro-");

  // (d) diretório criado pelo próprio caso, com o prefixo do caso → apagado.
  const proprio = mkdtempSync(path.join(tmpdir(), `${PREFIXO}sonda-`));
  writeFileSync(path.join(proprio, "arquivo.txt"), "conteúdo da sonda");
  removeScopedDir(proprio, PREFIXO);
  assert.equal(existsSync(proprio), false, "o dir do próprio caso com o prefixo do caso é apagado");
});

// ---------------------------------------------------------------- quem escreve dentro da própria organização

type EscopoGravado = { readonly id?: string; readonly scope_type: string; readonly branch_id?: string; readonly yard_id?: string; readonly team_id?: string };
type Desfecho = { readonly ok: true } | { readonly ok: false; readonly status: number; readonly code: string; readonly reason: string; readonly message: string };

const ORG = "00000000-0000-4000-8000-0000000fc101";
const LOGO = { entityType: "", entityId: "", file: uploadFile(PNG_BYTES, "logo.png", "image/png") } as never;

async function cenario() {
  const [{ BranchService }, { InMemoryBranchRepository }] = await Promise.all([
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/branches/branch.repository.js"),
  ]);
  const repo = new InMemoryBranchRepository();
  const alcances = new Map<string, readonly EscopoGravado[]>();
  // Dublê do armazenamento: conta as chamadas. Recusa certa não chega até ele.
  const armazenamento = { enviados: 0, apagados: 0 };
  const anexos = {
    createUploadedAttachment: async () => ({ id: randomUUID(), n: (armazenamento.enviados += 1) }),
    deleteAttachment: async () => ({ n: (armazenamento.apagados += 1) }),
  };
  const service = new BranchService(repo, async () => anexos as never, {
    listByUserForTenant: async (userId: string, tenantId: string) => (tenantId === ORG ? alcances.get(userId) ?? [] : []),
  });
  const semear = new BranchService(repo);
  const pessoa = (alcance: readonly EscopoGravado[], ...roles: Role[]) => {
    const userId = randomUUID();
    alcances.set(userId, alcance);
    return { tenantId: ORG, userId, roles: roles.length ? roles : ["manager"], permissions: ["branches:create", "branches:update"] } as never;
  };
  const semente = pessoa([{ scope_type: "ORGANIZATION" }]);
  const nova = async (corpo: Record<string, unknown>) => (await semear.create(semente, { ...FILIAL_COMPLETA, ...corpo })).id;
  const X = await nova({ name: "Filial X", code: "X" });
  const Y = await nova({ name: "Filial Y", code: "Y" });
  const patioX = randomUUID();
  const patioY = randomUUID();
  repo.registerYardForTests(ORG, patioX, X);
  repo.registerYardForTests(ORG, patioY, Y);
  const S = await nova({ name: "Setor S", code: "S", kind: "SETOR", parent_branch_id: X });
  const T = await nova({ name: "Setor T", code: "T", kind: "SETOR", parent_branch_id: Y });
  const U = await nova({ name: "Unidade U", code: "U", kind: "UOP", parent_branch_id: S, yard_id: patioX });

  const desfecho = async (ato: Promise<unknown>): Promise<Desfecho> => {
    try {
      await ato;
      return { ok: true };
    } catch (error) {
      const { status, statusCode, code, reason, message } = error as Record<string, never>;
      assert.ok(reason, `erro inesperado: ${String(error)}`);
      return { ok: false, status: status ?? statusCode, code, reason, message };
    }
  };
  const retrato = async () => JSON.stringify((await repo.list({ tenantId: ORG, limit: 100, offset: 0 })).items);
  const filial = (id: string): EscopoGravado => ({ scope_type: "BRANCH", branch_id: id });
  const patio = (id: string): EscopoGravado => ({ scope_type: "YARD", yard_id: id });
  return { service, pessoa, desfecho, retrato, armazenamento, filial, patio, X, Y, S, T, U, patioX, patioY };
}

const PASSOU: Desfecho = { ok: true };
const SO_EMPRESA_INTEIRA: Desfecho = {
  ok: false, status: 403, code: "FORBIDDEN", reason: "org_scope_forbidden", message: "Só quem vê a empresa inteira pode criar filial.",
};

test("T-FIL-01 ator de pátio ou de outra filial recebe o 404 da filial desconhecida ao renomear e ao trocar ou apagar o logotipo", async () => {
  const c = await cenario();
  await c.service.uploadLogo(c.pessoa([{ scope_type: "ORGANIZATION" }]), c.X, LOGO);
  const chamadas = { ...c.armazenamento };
  const antes = await c.retrato();
  const pessoas = {
    "só o pátio de X": c.pessoa([c.patio(c.patioX)]),
    "outra filial": c.pessoa([c.filial(c.Y), c.patio(c.patioY)]),
    "outra filial e o pátio de X": c.pessoa([c.filial(c.Y), c.patio(c.patioX)]),
    "só o setor de X": c.pessoa([c.filial(c.S)]),
    "só equipe": c.pessoa([{ scope_type: "TEAM", team_id: randomUUID() }]),
    "nenhum acesso": c.pessoa([]),
    "administrador só com o pátio de X": c.pessoa([c.patio(c.patioX)], "tenant_admin"),
    "administrador da filial Y": c.pessoa([c.filial(c.Y)], "tenant_admin"),
    "gestor e administrador só com o pátio de X": c.pessoa([c.patio(c.patioX)], "manager", "tenant_admin"),
    "Admin da Plataforma só com o pátio de X": c.pessoa([c.patio(c.patioX)], "platform_admin"),
    "Admin da Plataforma sem acesso gravado": c.pessoa([], "platform_admin"),
    "super administrador sem acesso gravado": c.pessoa([], "super_admin"),
  };
  for (const [quem, ator] of Object.entries(pessoas)) {
    const atos = {
      renomear: (id: string) => c.service.update(ator, id, { name: "Outro nome" }),
      desativar: (id: string) => c.service.update(ator, id, { status: "inactive" }),
      enviar: (id: string) => c.service.uploadLogo(ator, id, LOGO),
      apagar: (id: string) => c.service.removeLogo(ator, id),
      "porta genérica": (id: string) => c.service.assertLogoWritable(ator, id),
    };
    for (const [ato, fazer] of Object.entries(atos)) {
      const recusa = await c.desfecho(fazer(c.X));
      assert.equal(recusa.ok ? 200 : recusa.status, 404, `${quem} · ${ato}`);
      assert.deepEqual(recusa, await c.desfecho(fazer(randomUUID())), `${quem} · ${ato}: igual à filial desconhecida`);
    }
  }
  assert.equal(await c.retrato(), antes, "nenhuma filial mudou");
  assert.deepEqual(c.armazenamento, chamadas, "o armazenamento não foi chamado");
});

test("T-FIL-02 organização inteira, BRANCH X e filial legada X escrevem na filial X e no setor dela, e BRANCH X não escreve em Y", async () => {
  const c = await cenario();
  // A filial antiga do cadastro chega do leitor canônico como BRANCH: aqui é a mesma linha; no banco, T-FIL-DB-01.
  const deX = c.pessoa([c.filial(c.X), c.patio(c.patioX)]);
  const administradorDeX = c.pessoa([c.filial(c.X)], "tenant_admin");
  const inteiros = {
    "empresa inteira": c.pessoa([{ scope_type: "ORGANIZATION" }]),
    "administrador sem acesso gravado": c.pessoa([], "tenant_admin"),
    "gestor e administrador sem acesso gravado": c.pessoa([], "manager", "tenant_admin"),
    "administrador só com a filial antiga Y": c.pessoa(
      [{ ...c.filial(c.Y), id: `legacy-branch:${c.Y}` }, { ...c.patio(c.patioY), id: `derived-yard:${c.patioY}` }], "tenant_admin",
    ),
    "Admin da Plataforma com a empresa inteira": c.pessoa([{ scope_type: "ORGANIZATION" }], "platform_admin"),
    "super administrador com a empresa inteira": c.pessoa([{ scope_type: "ORGANIZATION" }], "super_admin"),
  };
  for (const [quem, ator] of Object.entries({ "filial X": deX, "administrador da filial X": administradorDeX, ...inteiros })) {
    for (const [onde, id] of Object.entries({ X: c.X, "setor S": c.S, "unidade U": c.U })) {
      assert.deepEqual(await c.desfecho(c.service.update(ator, id, { name: `${onde} por ${quem}`.slice(0, 60) })), PASSOU, `${quem} edita ${onde}`);
      assert.deepEqual(await c.desfecho(c.service.uploadLogo(ator, id, LOGO)), PASSOU, `${quem} envia o logotipo de ${onde}`);
      assert.deepEqual(await c.desfecho(c.service.assertLogoWritable(ator, id)), PASSOU, `${quem} passa na porta genérica de ${onde}`);
      assert.deepEqual(await c.desfecho(c.service.removeLogo(ator, id)), PASSOU, `${quem} apaga o logotipo de ${onde}`);
    }
    for (const id of [c.Y, c.T]) {
      const outra = await c.desfecho(c.service.update(ator, id, { name: "Lado Y" }));
      assert.equal(outra.ok ? 200 : outra.status, quem.endsWith("filial X") ? 404 : 200, `${quem} no lado Y`);
    }
  }
  // O alcance gravado no próprio setor vale só para ele.
  const doSetor = c.pessoa([c.filial(c.S)]);
  assert.deepEqual(await c.desfecho(c.service.update(doSetor, c.S, { name: "Setor S renomeado" })), PASSOU);
  const unidade = await c.desfecho(c.service.update(doSetor, c.U, { name: "Unidade" }));
  assert.equal(unidade.ok ? 200 : unidade.status, 404, "o setor não dá a unidade");
});

test("T-FIL-03 criar filial só com a organização inteira e criar setor só com a filial dona no escopo", async () => {
  const c = await cenario();
  const restritos = {
    "filial X": c.pessoa([c.filial(c.X)]),
    "filiais X e Y": c.pessoa([c.filial(c.X), c.filial(c.Y)]),
    "só o pátio de X": c.pessoa([c.patio(c.patioX)]),
    "nenhum acesso": c.pessoa([]),
    "administrador só com o pátio de X": c.pessoa([c.patio(c.patioX)], "tenant_admin"),
    "administrador da filial X": c.pessoa([c.filial(c.X)], "tenant_admin"),
    "Admin da Plataforma sem acesso gravado": c.pessoa([], "platform_admin"),
    "super administrador sem acesso gravado": c.pessoa([], "super_admin"),
  };
  const antes = await c.retrato();
  for (const [quem, ator] of Object.entries(restritos)) {
    assert.deepEqual(await c.desfecho(c.service.create(ator, { ...FILIAL_COMPLETA, name: "Nova", code: "N" })), SO_EMPRESA_INTEIRA, quem);
    assert.deepEqual(await c.desfecho(c.service.create(ator, { ...FILIAL_COMPLETA, name: "Nova", code: "N", kind: "FILIAL" })), SO_EMPRESA_INTEIRA, `${quem}, tipo escrito`);
  }
  const setor = (ator: never, pai: string) => c.desfecho(c.service.create(ator, { name: "Setor", code: randomUUID().slice(0, 8), kind: "SETOR", parent_branch_id: pai }));
  const unidade = (ator: never, pai: string, yard: string) =>
    c.desfecho(c.service.create(ator, { name: "Unidade", code: randomUUID().slice(0, 8), kind: "UOP", parent_branch_id: pai, yard_id: yard }));
  for (const quem of ["só o pátio de X", "nenhum acesso"] as const) {
    const recusa = await setor(restritos[quem], c.X);
    assert.equal(recusa.ok ? 201 : recusa.status, 422, `${quem} não cria setor em X`);
    assert.deepEqual(recusa, await setor(restritos[quem], randomUUID()), `${quem}: igual ao pai desconhecido`);
    const semUnidade = await unidade(restritos[quem], c.S, c.patioX);
    assert.equal(semUnidade.ok ? 201 : semUnidade.status, 422, `${quem} não cria unidade em S`);
    assert.deepEqual(semUnidade, await unidade(restritos[quem], randomUUID(), c.patioX), `${quem}: igual ao setor desconhecido`);
  }
  assert.deepEqual(await setor(restritos["filial X"], c.Y), await setor(restritos["filial X"], randomUUID()), "filial X não cria setor em Y");
  assert.equal(await c.retrato(), antes, "nada foi criado");

  assert.deepEqual(await setor(restritos["filial X"], c.X), PASSOU, "filial X cria setor em X");
  assert.deepEqual(await unidade(restritos["filial X"], c.S, c.patioX), PASSOU, "filial X cria unidade em S");
  for (const ator of [c.pessoa([{ scope_type: "ORGANIZATION" }]), c.pessoa([], "tenant_admin"), c.pessoa([{ scope_type: "ORGANIZATION" }], "platform_admin")]) {
    assert.deepEqual(await c.desfecho(c.service.create(ator, { ...FILIAL_COMPLETA, name: "Nova", code: randomUUID().slice(0, 8) })), PASSOU, "empresa inteira e administrador criam filial");
  }
});

test("T-FIL-04 mover setor ou unidade exige a filial dona de antes e de depois", async () => {
  const c = await cenario();
  const soX = c.pessoa([c.filial(c.X)]);
  const soY = c.pessoa([c.filial(c.Y)]);
  const asDuas = c.pessoa([c.filial(c.X), c.filial(c.Y)]);
  const setorEY = c.pessoa([c.filial(c.S), c.filial(c.Y)]);
  const antes = await c.retrato();
  const mover = (ator: never, id: string, corpo: Record<string, unknown>) => c.desfecho(c.service.update(ator, id, corpo));

  const paraY = await mover(soX, c.S, { parent_branch_id: c.Y });
  assert.equal(paraY.ok ? 200 : paraY.status, 422, "S de X para Y só com X");
  assert.deepEqual(paraY, await mover(soX, c.S, { parent_branch_id: randomUUID() }), "destino fora do alcance = destino desconhecido");
  for (const [quem, ator] of Object.entries({ "só Y": soY, "o setor e Y, sem X": setorEY })) {
    const recusa = await mover(ator, c.S, { parent_branch_id: c.Y });
    assert.equal(recusa.ok ? 200 : recusa.status, 404, quem);
    assert.deepEqual(recusa, await mover(ator, randomUUID(), { parent_branch_id: c.Y }), `${quem}: igual ao setor desconhecido`);
  }
  const unidadeParaY = await mover(soX, c.U, { parent_branch_id: c.T, yard_id: c.patioY });
  assert.equal(unidadeParaY.ok ? 200 : unidadeParaY.status, 422, "U para setor de Y só com X");
  assert.deepEqual(unidadeParaY, await mover(soX, c.U, { parent_branch_id: randomUUID(), yard_id: c.patioY }), "igual ao setor desconhecido");
  const filialViraSetor = await mover(soX, c.X, { kind: "SETOR", parent_branch_id: c.Y });
  assert.equal(filialViraSetor.ok ? 200 : filialViraSetor.status, 422, "X vira setor de Y só com X");
  for (const ator of [soX, asDuas]) {
    assert.deepEqual(await mover(ator, c.S, { kind: "FILIAL", parent_branch_id: null }), SO_EMPRESA_INTEIRA, "setor que vira filial");
    assert.deepEqual(await mover(ator, c.U, { kind: "FILIAL" }), SO_EMPRESA_INTEIRA, "unidade que vira filial");
  }
  assert.equal(await c.retrato(), antes, "nada mudou");

  // O formulário reenvia o mesmo pai e o mesmo tipo: não é mudança de filial.
  assert.deepEqual(await mover(setorEY, c.S, { name: "Setor S", kind: "SETOR", parent_branch_id: c.X }), PASSOU, "mesmo pai reenviado");
  assert.deepEqual(await mover(asDuas, c.S, { parent_branch_id: c.Y }), PASSOU, "S para Y com as duas");
  assert.deepEqual(await mover(c.pessoa([], "tenant_admin"), c.U, { kind: "FILIAL" }), PASSOU, "administrador transforma unidade em filial");
});
