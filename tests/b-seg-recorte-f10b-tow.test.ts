// B-SEG-RECORTE-PATIO (F10b) — a regra de filial do guincheiro vive no repositório Prisma (mesmo Path B da F10a).
// Provas SEM banco: a semântica do helper compartilhado e a cardinalidade das linhas-âncora das mutações M10b-*.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  canReadBranchResource,
  canWriteBranchResource,
  resolveReadableBranchResourceScope,
  type YardBranch,
  type YardBranchReader,
} from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { resolveUserAccessScope, type UserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const tenantId = randomUUID();
const branchX = randomUUID();
const branchY = randomUUID();
const yardA = randomUUID();
const yards: YardBranchReader = { listYardBranches: async (ids) => (ids.includes(yardA) ? [{ yardId: yardA, branchId: branchX }] : []) };

test("T-F10b-SVC/helper-write-from-user: a origem sem filial exige a organização (a geral não cabe em filial nem pátio)", () => {
  const byNull = (scopes: readonly UserAccessScope[]) => canWriteBranchResource(resolveUserAccessScope(scopes), null);
  assert.equal(byNull([{ type: "ORGANIZATION", resourceId: null }]), true);
  assert.equal(byNull([{ type: "BRANCH", resourceId: branchX }]), false);
  assert.equal(byNull([{ type: "YARD", resourceId: yardA }]), false);
  assert.equal(byNull([]), false);
});

test("T-F10b-SVC/helper-read: guincheiro da filial dos pátios e os gerais; a filial alheia fica fora", async () => {
  const readable = await resolveReadableBranchResourceScope(resolveUserAccessScope([{ type: "YARD", resourceId: yardA }]), yards, tenantId);
  assert.deepEqual([branchX, branchY, null].map((branchId) => canReadBranchResource(readable, branchId)), [true, false, true]);
});

test("T-F10b-REG/ancoras: cada mutação M10b retira uma linha âncora e só há uma de cada", () => {
  const source = readFileSync("src/modules/tow-drivers/tow-driver-prisma.repository.ts", "utf8");
  for (const anchor of [
    "// segrecorte:F10b:list predicate",
    "// segrecorte:F10b:get predicate",
    "// segrecorte:F10b:create predicate",
    "// segrecorte:F10b:from-user predicate",
    "// segrecorte:F10b:update predicate",
    "// segrecorte:F10b:empty predicate",
  ]) {
    const count = source.split(anchor).length - 1;
    assert.equal(count, 1, `âncora "${anchor}" deve ocorrer exatamente 1 vez (ocorreu ${count})`);
  }
});

test("T-F10b-COMPOSE: a regra de filial do guincheiro está no repositório Prisma, no mesmo client/RLS do alcance", () => {
  const source = readFileSync("src/modules/tow-drivers/tow-driver-prisma.repository.ts", "utf8");
  assert.ok(source.includes("readEffectiveReachInTx"), "o alcance efetivo é lido na transação");
  assert.ok(source.includes("resolveReadableBranchResourceScope"), "a leitura divide a filial pelo helper compartilhado");
  assert.ok(source.includes("canWriteBranchResource"), "a escrita usa o portão de filial");
  assert.ok(source.includes('if (!canWriteBranchResource(reach, null)) throw branchWriteForbidden(); // segrecorte:F10b:from-user predicate'), "from-user nasce sem filial e exige a organização");
});