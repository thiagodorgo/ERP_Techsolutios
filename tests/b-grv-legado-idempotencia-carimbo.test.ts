// B-GRV-LEGADO-IDEMPOTENCIA T-08 · CA-08 — baseline de carimbos repetidos (23 carimbos / 71 diretórios) congelada em
// `CARIMBOS_REPETIDOS` e G8 do guard. Sem banco: roda no job `backend`.
//
// POR QUE ESTE ARQUIVO EXISTE: a carga inteira-por-organização depende da ordem em que as migrações são aplicadas; um
// carimbo repetido novo (dois diretórios com o mesmo prefixo de 14 dígitos) pode esconder uma ordem divergente entre a
// aplicação lexical e a ordem de entrada. O plano D5 congela a repetição atual e só permite SHRINK — EXCETO reconstrução
// de baseline quando a MAIN introduz repetição nova (fora do controle deste bloco): G8 acusa a repetição nova e o
// congelado que deixou de repetir. A lista NÃO cresce para esconder erro deste bloco.
//
// BASELINE: o plano media 276 migrações / 21 carimbos / 67 diretórios. A main avançou e trouxe
// `20261218120000_legacy_custody_signed_events`, que colide com a pré-existente
// `20261218120000_add_maintenance_order_supplier_id` — o prefixo 20261218120000 passa a repetir 2× (21 -> 22 carimbos,
// 67 -> 69 diretórios). Reconstrução de baseline ABSORVENDO a repetição que a main criou; não é abrandamento do bloco.
// Depois a main trouxe `20261218200000_add_purchase_quote` e `20261218200000_grant_authority_credentials_screen` (o
// prefixo 20261218200000 repete 2×: 22 -> 23 carimbos, 69 -> 71 diretórios), absorvido pelo mesmo critério.
// O teste assere o conjunto exato (23/71) e um piso para o total que avança com a main.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CARIMBOS_REPETIDOS, DIRETORIOS_REPETIDOS_EXATOS, REPO_MIGRATIONS_DIR, auditMigrationsDir } from "../scripts/migration-transaction-guard.mjs";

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

test("B-GRV-IDEMP T-08: baseline 283 23 71 e repetição nova geram G8", () => {
  // (1) A lista congelada está íntegra: 23 carimbos, únicos, prefixos de 14 dígitos, e IGUAL ao disco (nem repetição
  // nova escondida, nem congelado que sumiu). Só cresceu por repetição que a main criou.
  assert.equal(CARIMBOS_REPETIDOS.length, 23, "CARIMBOS_REPETIDOS congela 23 carimbos (main criou repetição nova)");
  assert.equal(new Set(CARIMBOS_REPETIDOS).size, 23, "carimbo congelado duplicado na lista");
  for (const carimbo of CARIMBOS_REPETIDOS) assert.match(carimbo, /^\d{14}$/, `prefixo de 14 dígitos: ${carimbo}`);

  const freq = frequencias(DISK);
  const repetidosNoDisco = [...freq.entries()].filter(([, c]) => c >= 2).map(([s]) => s).sort();
  assert.deepEqual(repetidosNoDisco, [...CARIMBOS_REPETIDOS].sort(), "conjunto congelado == carimbos repetidos do disco");
  const dirsRepetidos = DISK.filter((name) => (freq.get(name.slice(0, 14)) ?? 0) >= 2);
  assert.equal(dirsRepetidos.length, 71, "71 diretórios pertencem a carimbos repetidos");
  assert.ok(DISK.length >= 276, `total ${DISK.length} não pode ter encolhido abaixo da baseline 276`);

  // (2) Baseline verde: o guard sobre o disco real não tem NENHUMA violação G8 (outras regras — p.ex. G6 — são alheias
  // à CA-08 e têm o seu próprio teste).
  const real = auditMigrationsDir(REPO_MIGRATIONS_DIR);
  assert.deepEqual(
    real.violations.filter((v: Violation) => v.rule === "G8"),
    [],
    "o guard não pode acusar G8 no histórico real (23/71 congelados e íntegros)",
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

  // (5) Congelado por NOME EXATO: o conjunto do disco == o congelado, e todo carimbo exato também está no prefixo.
  for (const [carimbo, exatos] of Object.entries(DIRETORIOS_REPETIDOS_EXATOS)) {
    assert.ok(CARIMBOS_REPETIDOS.includes(carimbo), `carimbo exato fora de CARIMBOS_REPETIDOS: ${carimbo}`);
    assert.deepEqual(
      DISK.filter((name) => name.startsWith(carimbo)),
      [...exatos].sort(),
      `diretórios do disco com o carimbo ${carimbo} == congelado por nome`,
    );
  }

  // (6) Vermelho-controle: uma 3ª migração com o carimbo 20261218200000 continua G8, mesmo com o prefixo congelado.
  const terceira = tmpMigrations({
    "20261218200000_add_purchase_quote": "SELECT 1;",
    "20261218200000_grant_authority_credentials_screen": "SELECT 1;",
    "20261218200000_m05_11_stripe_ledger_outbox": "SELECT 1;",
  });
  try {
    const r = auditMigrationsDir(terceira, {
      anteriores: [],
      repetidos: ["20261218200000"],
      repetidosExatos: DIRETORIOS_REPETIDOS_EXATOS,
    });
    const g8 = r.violations.filter((v: Violation) => v.rule === "G8");
    assert.equal(g8.length, 1, "a 3ª migração com o carimbo congelado por nome é uma violação G8");
    assert.equal(g8[0]!.name, "20261218200000_m05_11_stripe_ledger_outbox");
    assert.match(g8[0]!.detail, /congelado por nome exato/);
    // controle: sem o congelamento por nome (só prefixo), a mesma árvore passaria — é o buraco que (6) fecha.
    const soPrefixo = auditMigrationsDir(terceira, { anteriores: [], repetidos: ["20261218200000"], repetidosExatos: {} });
    assert.deepEqual(soPrefixo.violations.filter((v: Violation) => v.rule === "G8"), []);
  } finally {
    fs.rmSync(terceira, { recursive: true, force: true });
  }

  // (7) Vermelho-controle: diretório congelado por nome que sumiu (renomeado) é G8.
  const renomeada = tmpMigrations({
    "20261218200000_add_purchase_quote": "SELECT 1;",
    "20261218200000_grant_authority_credentials_screen_v2": "SELECT 1;",
  });
  try {
    const r = auditMigrationsDir(renomeada, {
      anteriores: [],
      repetidos: ["20261218200000"],
      repetidosExatos: DIRETORIOS_REPETIDOS_EXATOS,
    });
    const nomes = r.violations.filter((v: Violation) => v.rule === "G8").map((v: Violation) => v.name).sort();
    assert.deepEqual(nomes, [
      "20261218200000_grant_authority_credentials_screen",
      "20261218200000_grant_authority_credentials_screen_v2",
    ]);
  } finally {
    fs.rmSync(renomeada, { recursive: true, force: true });
  }
});