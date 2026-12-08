import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

// B-GRAVE-REL-ALCADA-E-MASCARA — guarda de escopo nos fixtures -db (Emenda E-T5)
//
// Propriedade: TODO tests/*-db.test.ts cujo texto casa /createDefaultReleaseService|buildPrismaReleaseTermReaders/
// TEM de casar /INSERT INTO user_access_scopes|userAccessScope\.(create|createMany)/
// (semeia escopo para o operador).
//
// Hoje os únicos -db que casam o predicado são 5:
//   patio-livro-vazio-db, patio-leilao-diarias-db, b-leg-m03-04a-settlement-db (sem SEMEIA_ESCOPO → vermelho)
//   release-term-charges-db, release-term-db (com SEMEIA_ESCOPO → verde)
// O guard NÃO toca os new ReleaseService de 4 argumentos (docreq-db) — corretamente fora do predicado.

const TESTS_DIR = path.resolve(import.meta.dirname ?? ".", ".");
const CASA = /createDefaultReleaseService|buildPrismaReleaseTermReaders/;
const SEMEIA_ESCOPO = /INSERT INTO user_access_scopes|userAccessScope\.(create|createMany)/;

function dbTests(): string[] {
  return fs.readdirSync(TESTS_DIR).filter((f) => f.endsWith("-db.test.ts")).sort();
}

function ler(rel: string): string {
  return fs.readFileSync(path.join(TESTS_DIR, rel), "utf8");
}

const ARQUIVOS = dbTests();
const CASAM = ARQUIVOS.filter((f) => CASA.test(ler(f)));

test("T-GUARD — todo -db com createDefaultReleaseService ou buildPrismaReleaseTermReaders tem SEMEIA_ESCOPO ORGANIZATION/YARD no fixture", () => {
  assert.ok(CASAM.length >= 5, `esperados >=5 arquivos que casam, achou ${CASAM.length}: ${CASAM.join(", ")}`);
  const semGrant: string[] = [];
  for (const fn of CASAM) {
    if (!SEMEIA_ESCOPO.test(ler(fn))) semGrant.push(fn);
  }
  assert.deepStrictEqual(semGrant, [], `fixtures -db sem user_access_scopes: ${semGrant.join(", ")}`);
});