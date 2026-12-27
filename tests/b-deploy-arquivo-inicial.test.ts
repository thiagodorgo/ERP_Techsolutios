import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { parseApprovedFile } from "../scripts/acessos-iniciais.js";

const csv = "organizacao;pessoa;perfis;alcance;recursos;motivo;proposta;avisos\norg1;p1;operador;RESTRITO;YARD:y1;teste;ORGANIZACAO;aviso\n";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");

test("CA-03 arquivo aprovado vincula bytes, organização e decisão, nunca a proposta", () => {
  assert.deepEqual(parseApprovedFile(Buffer.from(csv), "org1", digest(csv)), [
    { personId: "p1", reach: "RESTRITO", resources: ["YARD:y1"], reason: "teste" },
  ]);
  assert.throws(() => parseApprovedFile(Buffer.from(csv.replace("YARD:y1", "YARD:y2")), "org1", digest(csv)), /resumo/);
  assert.throws(() => parseApprovedFile(Buffer.from(csv), "org2", digest(csv)), /organizacao/);
  assert.throws(() => parseApprovedFile(Buffer.from(csv), "org1", ""), /resumo/);
});

test("CA-03 arquivo ambíguo ou pessoa repetida é recusado", () => {
  const duplicate = csv + "org1;p1;operador;SEM_PATIO;;motivo;;\n";
  assert.throws(() => parseApprovedFile(Buffer.from(duplicate), "org1", digest(duplicate)), /duplicad/);
  const invalid = csv + "org1;p2;operador;RESTRITO;YARD:y2;motivo\n";
  assert.throws(() => parseApprovedFile(Buffer.from(invalid), "org1", digest(invalid)), /formato/);
});



test("CA-03 ferramenta incompleta não informa sucesso ao operador", async () => {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/acessos-iniciais.ts", "--gravar"], { encoding: "utf8" });
  assert.equal(result.status, 2);
});

test("CA-03 decisão sem alcance não pode ser interpretada como proposta", () => {
  const input = csv.replace("RESTRITO;YARD:y1", ";");
  const decision = parseApprovedFile(Buffer.from(input), "org1", digest(input));
  assert.equal(decision[0].reach, "");
  assert.deepEqual(decision[0].resources, []);
});

test("CA-03 arquivo com alcance vazio não pode virar plano de gravação", async () => {
  const { buildInitialAccessPlan } = await import("../src/modules/core-saas/access-scope/initial-access-batch.js");
  const input = csv.replace("RESTRITO;YARD:y1", ";");
  const decisions = parseApprovedFile(Buffer.from(input), "org1", digest(input));
  assert.throws(() => buildInitialAccessPlan([{ id: "p1", tenantId: "org1", tenantSlug: "empresa", active: true, hasBranch: false, profiles: [] }], decisions), /alcance_indefinido/);
});

test("CA-03 rejeita arquivo com identificador de pessoa composto só de espaços", () => {
  const input = csv.replace("org1;p1;", "org1;   ;");
  assert.throws(() => parseApprovedFile(Buffer.from(input), "org1", digest(input)), /formato_invalido/);
});

test("CA-17 recusa o destino dentro de um worktree antes de conectar ao banco", async () => {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/acessos-iniciais.ts",
    "--mostrar", "--arquivo", "inexistente.csv", "--saida", "docs",
    "--banco", "erp", "--organizacao-esperada", "org1",
  ], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /nomes_dentro_do_repositorio/);
});
