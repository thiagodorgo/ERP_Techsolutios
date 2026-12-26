// B-SEG-RECORTE-PATIO (F10a) — a regra de filial da viatura vive no repositório Prisma (sem leitor de escopo no
// serviço: F10a segue o "Path B" — a fiação default já resolve o alcance pela transação RLS). Aqui ficam as provas
// SEM banco: a semântica do helper compartilhado (lar único da regra) e a existência/cardinalidade das linhas-âncora
// que as mutações M10a-* têm de retirar, uma a uma.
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
const yardNoBranch = randomUUID();

const YARDS: readonly YardBranch[] = [
  { yardId: yardA, branchId: branchX },
  { yardId: yardNoBranch, branchId: null },
];
const yards: YardBranchReader = { listYardBranches: async (ids) => YARDS.filter((yard) => ids.includes(yard.yardId)) };

const READABLE = (scopes: readonly UserAccessScope[]) =>
  resolveReadableBranchResourceScope(resolveUserAccessScope(scopes), yards, tenantId);

test("T-F10a-SVC/helper-read: a leitura soma a filial real dos pátios e só o pátio traz as gerais", async () => {
  const reads = async (scopes: readonly UserAccessScope[]) => {
    const readable = await READABLE(scopes);
    return [branchX, branchY, null].map((branchId) => canReadBranchResource(readable, branchId));
  };
  assert.deepEqual(await reads([{ type: "ORGANIZATION", resourceId: null }]), [true, true, true]);
  assert.deepEqual(await reads([{ type: "YARD", resourceId: yardA }]), [true, false, true], "pátio A vê a filial X e a geral");
  assert.deepEqual(await reads([{ type: "YARD", resourceId: yardNoBranch }]), [false, false, true], "pátio sem filial vê só a geral");
  assert.deepEqual(await reads([{ type: "BRANCH", resourceId: branchX }]), [true, false, false], "filial sem pátio derivado só lê a própria filial (as gerais chegam na derivação)");
  assert.deepEqual(await reads([]), [false, false, false]);
  assert.deepEqual(await reads([{ type: "YARD", resourceId: randomUUID() }]), [false, false, false], "pátio que o leitor não confirma não alcança nada");

  // O alcance canônico (readEffectiveReachInTx) DERIVA os pátios da filial antes de chamar o helper; sem essa
  // derivação a filial não alcançaria a geral. Aqui simulo o escopo já derivado para provar o contrato completo.
  const derived = resolveUserAccessScope([{ type: "BRANCH", resourceId: branchX }]);
  const derivedWithYards = { ...derived, yardIds: new Set([yardA]) };
  const readableDerived = await resolveReadableBranchResourceScope(derivedWithYards, yards, tenantId);
  assert.deepEqual(
    [branchX, branchY, null].map((branchId) => canReadBranchResource(readableDerived, branchId)),
    [true, false, true],
    "filial X com o pátio A derivado alcança a filial X e a geral",
  );
});

test("T-F10a-SVC/helper-write: gravar exige a própria filial; a geral, só a organização; pátio não grava", () => {
  const writes = (scopes: readonly UserAccessScope[]) => [branchX, branchY, null].map((branchId) => canWriteBranchResource(resolveUserAccessScope(scopes), branchId));
  assert.deepEqual(writes([{ type: "ORGANIZATION", resourceId: null }]), [true, true, true]);
  assert.deepEqual(writes([{ type: "BRANCH", resourceId: branchX }]), [true, false, false]);
  assert.deepEqual(writes([{ type: "YARD", resourceId: yardA }]), [false, false, false], "pátio A vê mas não edita");
  assert.deepEqual(writes([]), [false, false, false]);
});

test("T-F10a-REG/ancoras: cada mutação M10a retira uma linha âncora e só há uma de cada", () => {
  const source = readFileSync("src/modules/provider-vehicles/provider-vehicle-prisma.repository.ts", "utf8");
  for (const anchor of [
    "// segrecorte:F10a:list predicate",
    "// segrecorte:F10a:get predicate",
    "// segrecorte:F10a:create predicate",
    "// segrecorte:F10a:update predicate",
    "// segrecorte:F10a:empty predicate",
  ]) {
    const count = source.split(anchor).length - 1;
    assert.equal(count, 1, `âncora "${anchor}" deve ocorrer exatamente 1 vez (ocorreu ${count})`);
  }
});

test("T-F10a-COMPOSE: a regra de filial da viatura está na mesma transação RLS do repositório default", () => {
  // Path B: não há reader de escopo no serviço — o recorte entra pelo repositório Prisma, no mesmo client/RLS da consulta.
  const source = readFileSync("src/modules/provider-vehicles/provider-vehicle-prisma.repository.ts", "utf8");
  assert.ok(source.includes("resolveCanonicalUserAccessScopes") || source.includes("readEffectiveReachInTx"), "o alcance efetivo é lido na transação");
  assert.ok(source.includes("resolveReadableBranchResourceScope"), "a leitura divide a filial pelo helper compartilhado");
  assert.ok(source.includes("canWriteBranchResource"), "a escrita usa o portão de filial");
});