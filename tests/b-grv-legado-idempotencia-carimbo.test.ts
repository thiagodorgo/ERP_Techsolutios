// B-GRV-LEGADO-IDEMPOTENCIA T-08 · CA-08 — baseline de carimbos repetidos (21 carimbos / 67 diretórios) congelada em
// `CARIMBOS_REPETIDOS` e G8 do guard. Sem banco: roda no job `backend`.
//
// POR QUE ESTE ARQUIVO EXISTE: a carga inteira-por-organização depende da ordem em que as migrações são aplicadas; um
// carimbo repetido novo (dois diretórios com o mesmo prefixo de 14 dígitos) pode esconder uma ordem divergente entre a
// aplicação lexical e a ordem de entrada. O plano D5 congela a repetição atual e só permite SHRINK: G8 acusa a repetição
// nova e o congelado que deixou de repetir. A lista congelada NÃO cresce para esconder erro (`CARIMBOS_REPETIDOS.length`
// permanece 21).
//
// BASELINE: o plano media 276 migrações / 21 carimbos / 67 diretórios. A main avançou 2 migrações singleton
// (20261215120000_link_process_print_to_versioned_document, 20261216093000_add_terms_print_permission) e este bloco
// acrescenta 20261218110000_legacy_import_tenant_lease: total 276 -> 280, com 21/67 INALTERADOS (os 3 carimbos novos têm
// contagem 1). O teste assere os invariantes estáveis (21/67 + conjunto exato) e não chumba um total que avança com a main.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CARIMBOS_REPETIDOS, REPO_MIGRATIONS_DIR, auditMigrationsDir } from "../scripts/migration-transaction-guard.mjs";

type Violation = { rule: string; name: string; detail: string };

const DISK = fs
  .readdirSync(REPO_MIGRATIONS_DIR, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

function frequencias(names: string[]): Map<string, number> {
  const freq = new Map<string, number>();
  for (const name of names) {
    const carimbo = name.slice(0, 14);
    freq.set(carimbo, (freq.get(carimbo) ?? 0) + 1);
  }
  return freq;
}

function tmpMigrations(entries: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b-grv-carimbo-"));
  for (const [name, sql] of Object.entries(entries)) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "migration.sql"), sql);
  }
  return dir;
}

test("B-GRV-IDEMP T-08: baseline 276 21 67 e repetição nova geram G8", () => {
  // (1) A lista congelada está íntegra: 21 carimbos, únicos, prefixos de 14 dígitos, e IGUAL ao disco (nem repetição
  // nova escondida, nem congelado que sumiu). A lista não cresce para esconder erro.
  assert.equal(CARIMBOS_REPETIDOS.length, 21, "CARIMBOS_REPETIDOS congela 21 carimbos e SÓ ENCOLHE");
  assert.equal(new Set(CARIMBOS_REPETIDOS).size, 21, "carimbo congelado duplicado na lista");
  for (const carimbo of CARIMBOS_REPETIDOS) assert.match(carimbo, /^\d{14}$/, `prefixo de 14 dígitos: ${carimbo}`);

  const freq = frequencias(DISK);
  const repetidosNoDisco = [...freq.entries()].filter(([, c]) => c >= 2).map(([s]) => s).sort();
  assert.deepEqual(repetidosNoDisco, [...CARIMBOS_REPETIDOS].sort(), "conjunto congelado == carimbos repetidos do disco");
  const dirsRepetidos = DISK.filter((name) => (freq.get(name.slice(0, 14)) ?? 0) >= 2);
  assert.equal(dirsRepetidos.length, 67, "67 diretórios pertencem a carimbos repetidos");
  assert.ok(DISK.length >= 276, `total ${DISK.length} não pode ter encolhido abaixo da baseline 276`);

  // (2) Baseline verde: o guard sobre o disco real não tem NENHUMA violação G8 (outras regras — p.ex. G6 — são alheias
  // à CA-08 e têm o seu próprio teste).
  const real = auditMigrationsDir(REPO_MIGRATIONS_DIR);
  assert.deepEqual(
    real.violations.filter((v: Violation) => v.rule === "G8"),
    [],
    "o guard não pode acusar G8 no histórico real (21/67 congelados e íntegros)",
  );

  // (3) Vermelho-controle: repetição NOVA (prefixo com >= 2 diretórios fora da lista congelada) gera G8.
  const nova = tmpMigrations({
    "20999999000000_alfa": "SELECT 1;",
    "20999999000000_beta": "SELECT 1;",
  });
  try {
    const r = auditMigrationsDir(nova, { anteriores: [] });
    const g8 = r.violations.filter((v: Violation) => v.rule === "G8");
    assert.equal(g8.length, 1, "repetição nova fora da lista congelada é uma única violação G8");
    assert.equal(g8[0]!.name, "20999999000000");
    assert.match(g8[0]!.detail, /sem congelação/);
  } finally {
    fs.rmSync(nova, { recursive: true, force: true });
  }

  // (4) Vermelho-controle: congelado que DEIXOU DE REPETIR (prefixo da lista com só 1 diretório) gera G8.
  const sumiu = tmpMigrations({ "20261205150000_grant_fiscal_documents_screen": "SELECT 1;" });
  try {
    const r = auditMigrationsDir(sumiu, { anteriores: [], repetidos: ["20261205150000"] });
    const g8 = r.violations.filter((v: Violation) => v.rule === "G8");
    assert.equal(g8.length, 1, "congelado que deixou de repetir é uma violação G8");
    assert.equal(g8[0]!.name, "20261205150000");
    assert.match(g8[0]!.detail, /deixou de repetir/);
  } finally {
    fs.rmSync(sumiu, { recursive: true, force: true });
  }
});