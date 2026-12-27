// B-SEG-FILIAL-LEITURA — PP-SEG-FILIAL-RECURSO (decisoes-dono.md): a LEITURA da filial (list, get, logotipo)
// recorta pelo alcance. Quem só tem o pátio lê a filial que o contém (e o que pende dela); não lê as outras;
// quem tem a filial ou a empresa inteira vê a dele. Recusa = 404 do inexistente. Não afeta a escrita
// (ter o pátio não dá a filial para escrever — coberto por b-seg-filial-escrita.test.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Role } from "../src/modules/core-saas/permissions/catalog.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";

type EscopoGravado = { readonly id?: string; readonly scope_type: string; readonly branch_id?: string; readonly yard_id?: string; readonly team_id?: string };

const ORG = "00000000-0000-4000-8000-0000000fc201";
const LOGO = { entityType: "", entityId: "", file: { sizeBytes: 10, mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) } } as never;

async function cenario() {
  const [{ BranchService }, { InMemoryBranchRepository }] = await Promise.all([
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/branches/branch.repository.js"),
  ]);
  const repo = new InMemoryBranchRepository();
  const alcances = new Map<string, readonly EscopoGravado[]>();
  const anexos = {
    createUploadedAttachment: async () => ({ id: randomUUID() }),
    deleteAttachment: async () => ({ n: 0 }),
    getBranchLogoDownload: async (_t: string, _b: string, logoId: string) => ({ body: Buffer.from(`logo-${logoId}`), fileName: "logo.png", mimeType: "image/png", sizeBytes: 9 }),
  };
  const service = new BranchService(repo, async () => anexos as never, {
    listByUserForTenant: async (userId: string, tenantId: string) => (tenantId === ORG ? alcances.get(userId) ?? [] : []),
  });
  const semear = new BranchService(repo);
  const pessoa = (alcance: readonly EscopoGravado[], ...roles: Role[]) => {
    const userId = randomUUID();
    alcances.set(userId, alcance);
    return { tenantId: ORG, userId, roles: roles.length ? roles : ["manager"], permissions: ["branches:read"] } as never;
  };
  const orgWide = pessoa([{ scope_type: "ORGANIZATION" }]);
  const X = (await semear.create(orgWide, { ...FILIAL_COMPLETA, name: "Filial X", code: "X" })).id;
  const Y = (await semear.create(orgWide, { ...FILIAL_COMPLETA, name: "Filial Y", code: "Y" })).id;
  const S = (await semear.create(orgWide, { name: "Setor S", code: "S", kind: "SETOR", parent_branch_id: X })).id;
  const T = (await semear.create(orgWide, { name: "Setor T", code: "T", kind: "SETOR", parent_branch_id: Y })).id;
  const patioX = randomUUID();
  const patioX2 = randomUUID();
  const patioY = randomUUID();
  repo.registerYardForTests(ORG, patioX, X);
  repo.registerYardForTests(ORG, patioX2, X);
  repo.registerYardForTests(ORG, patioY, Y);
  const U = (await semear.create(orgWide, { name: "Unidade U", code: "U", kind: "UOP", parent_branch_id: S, yard_id: patioX })).id;
  await service.uploadLogo(orgWide, X, LOGO);

  const filial = (id: string): EscopoGravado => ({ scope_type: "BRANCH", branch_id: id });
  const patio = (id: string): EscopoGravado => ({ scope_type: "YARD", yard_id: id });
  const ids = async () => (await service.list(orgWide, {})).items.map((b) => b.id);
  return { service, pessoa, orgWide, filial, patio, X, Y, S, T, U, patioX, patioX2, patioY, ids };
}

test("T-FIL-L1 quem só tem o pátio lê a própria filial e o que pende dela, não as outras, na lista", async () => {
  const c = await cenario();
  const soPatioX = c.pessoa([c.patio(c.patioX)]);
  const lista = await c.service.list(soPatioX, {});
  const ids = lista.items.map((b) => b.id);
  assert.deepEqual(new Set(ids), new Set([c.X, c.S, c.U]), "pátio de X vê X, S e U");
  assert.ok(!ids.includes(c.Y) && !ids.includes(c.T), "não vê Y nem T");
  assert.equal(lista.total, 3, "total do recorte");
});

test("T-FIL-L2 get e logotipo recusam com o 404 do inexistente para filial fora do alcance", async () => {
  const c = await cenario();
  const soPatioX = c.pessoa([c.patio(c.patioX)]);
  const filialX = c.pessoa([c.filial(c.X)]);
  const orgWide = c.orgWide;

  const le = async (actor: never, id: string): Promise<number> => {
    try { await c.service.get(actor, id); return 200; } catch (e) { return (e as { statusCode?: number }).statusCode ?? 0; }
  };
  const logo = async (actor: never, id: string): Promise<number> => {
    try { await c.service.getLogoDownload(actor, id); return 200; } catch (e) { return (e as { statusCode?: number }).statusCode ?? 0; }
  };

  // Filial X é alcançada por pátio, por filial e pela empresa inteira.
  assert.equal(await le(soPatioX, c.X), 200, "pátio de X lê X");
  assert.equal(await logo(soPatioX, c.X), 200, "pátio de X baixa o logo de X");
  assert.equal(await le(filialX, c.X), 200, "filial X lê X");
  assert.equal(await le(orgWide, c.X), 200, "empresa inteira lê X");

  // Setor/união pendem da filial alcançada.
  assert.equal(await le(soPatioX, c.S), 200, "pátio de X lê o setor de X");
  assert.equal(await le(soPatioX, c.U), 200, "pátio de X lê a unidade de X");

  // Filial Y (e o que pende dela) responde como inexistente.
  for (const id of [c.Y, c.T]) {
    assert.equal(await le(soPatioX, id), 404, `pátio de X não lê ${id}`);
    assert.deepEqual(await le(soPatioX, id), await le(soPatioX, randomUUID()), `404 igual ao desconhecido (${id})`);
    assert.equal(await logo(soPatioX, id), 404, `pátio de X não baixa o logo de ${id}`);
  }
  // O logo da outra filial tem o mesmo 404 do logo que não existe.
  assert.deepEqual(await logo(soPatioX, c.Y), await logo(soPatioX, randomUUID()), "logo de Y = logo desconhecido");
});

test("T-FIL-L3 logo por pátio: fora do alcance tem o MESMO corpo do pátio inexistente; o pátio irmão lê a filial", async () => {
  const c = await cenario();
  const soPatioX = c.pessoa([c.patio(c.patioX)]);
  const corpo = (e: unknown) => {
    const err = e as { statusCode?: number; code?: string; reason?: string; message?: string };
    return { status: err.statusCode ?? 0, code: err.code ?? "", reason: err.reason ?? "", message: err.message ?? "" };
  };
  const logoPorPatio = async (actor: never, yardId: string) => {
    try { await c.service.getLogoDownloadByYard(actor, yardId); return { status: 200, code: "", reason: "", message: "" }; }
    catch (e) { return corpo(e); }
  };

  const inexistente = await logoPorPatio(soPatioX, randomUUID());
  const foraDeAlcance = await logoPorPatio(soPatioX, c.patioY);
  assert.equal(foraDeAlcance.status, 404, "pátio da filial Y fora do alcance é recusado");
  assert.deepEqual(foraDeAlcance, inexistente, "corpo idêntico ao pátio inexistente (código, razão e mensagem)");
  assert.equal(foraDeAlcance.code, "BRANCH_LOGO_NOT_FOUND");
  assert.equal(foraDeAlcance.reason, "logo_not_found");
  assert.equal(foraDeAlcance.message, "Branch has no logo.");

  // Quem só tem o pátio lê a filial que o contém: o pátio irmão da MESMA filial alcançada baixa o mesmo logo.
  assert.equal((await logoPorPatio(soPatioX, c.patioX)).status, 200, "pátio de X baixa o logo da filial X");
  assert.equal((await logoPorPatio(soPatioX, c.patioX2)).status, 200, "pátio irmão da mesma filial lê o logo da filial");

  // Controle: a empresa inteira e quem tem a filial Y alcançam o pátio de Y (logo de Y existe para o controle).
  await c.service.uploadLogo(c.orgWide, c.Y, LOGO);
  assert.equal((await logoPorPatio(c.orgWide, c.patioY)).status, 200, "empresa inteira lê o logo pelo pátio de Y");
  assert.equal((await logoPorPatio(c.pessoa([c.filial(c.Y)]), c.patioY)).status, 200, "quem tem a filial Y lê o logo pelo pátio de Y");
});

test("T-FIL-L4 pedir o logo por ID preserva o alcance da filial", async () => {
  const c = await cenario();
  const { attachment } = await c.service.uploadLogo(c.orgWide, c.Y, LOGO);
  const deX = c.pessoa([c.patio(c.patioX)]);
  const deY = c.pessoa([c.patio(c.patioY)]);
  const historical = attachment.id;
  await c.service.uploadLogo(c.orgWide, c.Y, LOGO);
  const found = await c.service.getLogoDownload(deY, c.Y, historical);
  assert.deepEqual(found.body, Buffer.from(`logo-${historical}`));
  const notFound = { statusCode: 404, reason: "not_found" };
  await assert.rejects(() => c.service.getLogoDownload(deX, c.Y, historical), notFound);
  await assert.rejects(() => c.service.getLogoDownload(deX, randomUUID(), historical), notFound);
});
