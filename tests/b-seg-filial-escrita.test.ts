// B-SEG-FILIAL-ESCRITA — fase executável da EMENDA FILIAL-R1-2112 (CA-06): outra organização não escreve nem lê a
// filial, em memória, pelo app real (createApp no modo memória).
//
//   T-FIL-06 · o ator da organização B, com branches:create e branches:update, recebe o mesmo 404 da filial
//              desconhecida no PATCH da filial, no POST e no DELETE do logotipo, nas leituras da filial e nas duas
//              portas genéricas (POST /attachments com entity_type branch e DELETE /attachments/:id); a criação de
//              setor com pai da organização A dá a resposta do pai desconhecido; nenhuma filial, anexo ou arquivo
//              novo; as 4 leituras de filial dão os mesmos corpos para o ator da organização A antes e depois.
//
// As partes que definem QUEM escreve dentro da própria organização (CA-01 a CA-05 e CA-07) estão PARADAS até a
// resposta da pergunta P-SEG-FILIAL-QUEM-ESCREVE: nada aqui afirma nem muda essa regra.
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
  const filialX = await service.create(actorOf(ORG_A), { name: "Filial X", code: "FX" });
  const setorS = await service.create(actorOf(ORG_A), { name: "Setor S", code: "SS", kind: "SETOR", parent_branch_id: filialX.id });
  const logo = await service.uploadLogo(actorOf(ORG_A), filialX.id, {
    entityType: "", entityId: "", file: uploadFile(Buffer.concat([PNG_BYTES, Buffer.from([0xa])]), "logo-x.png", "image/png"),
  } as never);
  const filialZ = await service.create(actorOf(ORG_B), { name: "Filial Z", code: "FZ" });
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

function headers(f: Fixture, tenantId: string, role: "tenant_admin" | "manager"): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": f.users.get(`${tenantId}:${role}`)!.id, "x-role": role };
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
      const ownA = headers(f, ORG_A, "manager");
      const readsBefore = await readsOf(f, ownA);
      assert.deepEqual(readsBefore.map((reply) => reply.status), [200, 200, 200, 200], "as 4 leituras do ator da organização A");
      const before = await f.counts();
      assert.equal(before.attachments, 1, "o logotipo da filial X foi gravado");
      assert.ok(before.files >= 1, "o arquivo do logotipo está no armazenamento do teste");

      for (const role of ["tenant_admin", "manager"] as const) {
        const b = headers(f, ORG_B, role);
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
