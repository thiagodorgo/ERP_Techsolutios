// B-GRV-LEGADO-IDEMPOTENCIA T-08 · CA-08 — baseline de carimbos repetidos congelada em `DIRETORIOS_REPETIDOS_EXATOS`
// (uma fonte só; `CARIMBOS_REPETIDOS` deriva das chaves) e G8 do guard. Sem banco: roda no job `backend`.
//
// POR QUE ESTE ARQUIVO EXISTE: a carga inteira-por-organização depende da ordem em que as migrações são aplicadas; um
// carimbo repetido novo (dois diretórios com o mesmo prefixo de 14 dígitos) pode esconder uma ordem divergente entre a
// aplicação lexical e a ordem de entrada. O plano congela a repetição atual POR NOME EXATO e só permite SHRINK — EXCETO
// reconstrução de baseline quando a MAIN introduz repetição nova (fora do controle deste bloco): G8 acusa a repetição
// nova, o diretório a mais num carimbo congelado (M6) e o nome a menos (M7). A lista NÃO cresce para esconder erro deste bloco.
//
// EM-MF-R1 EM.5 muda a forma da asserção: saem os números literais ("23"/"71"); ficam a IGUALDADE DE NOMES
// (nomes do disco com carimbo repetido == nomes congelados) e o sha256 da lista congelada. Um piso para o total
// avança com a main.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CARIMBOS_REPETIDOS, DIRETORIOS_REPETIDOS_EXATOS, REPO_MIGRATIONS_DIR, auditMigrationsDir } from "../scripts/migration-transaction-guard.mjs";

// EM-MF-R1 EM.5: a lista congelada é uma fonte só (`DIRETORIOS_REPETIDOS_EXATOS`) e este teste cobra a IGUALDADE DE
// NOMES (disco == congelado) + o sha256 da lista congelada. O número literal ("23"/"71") sai: quem garante a
// integridade é a comparação por nome exato, não a contagem.
const NOMES_CONGELADOS = Object.values(DIRETORIOS_REPETIDOS_EXATOS).flat().sort();
const NOMES_CONGELADOS_SHA = "36b523024889d58c3fee98977f2b561ca80b49dbeaff9136a1b2e0ba9d951533";

const exatosDe = (carimbo: string): Record<string, readonly string[]> => ({
  [carimbo]: DIRETORIOS_REPETIDOS_EXATOS[carimbo] ?? [],
});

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

test("B-GRV-IDEMP T-08: baseline por nome exato e repetição nova geram G8", () => {
  // (1) A lista congelada está íntegra: uma fonte só (`CARIMBOS_REPETIDOS` deriva das chaves de
  // `DIRETORIOS_REPETIDOS_EXATOS`), prefixos de 14 dígitos, IGUAL ao disco por NOMES (nem repetição nova escondida,
  // nem congelado que sumiu) e o sha256 da lista congelada igual ao literal.
  assert.equal(CARIMBOS_REPETIDOS.length, Object.keys(DIRETORIOS_REPETIDOS_EXATOS).length, "CARIMBOS_REPETIDOS deriva das chaves de DIRETORIOS_REPETIDOS_EXATOS");
  assert.equal(new Set(CARIMBOS_REPETIDOS).size, CARIMBOS_REPETIDOS.length, "carimbo congelado duplicado na lista");
  for (const carimbo of CARIMBOS_REPETIDOS) assert.match(carimbo, /^\d{14}$/, `prefixo de 14 dígitos: ${carimbo}`);

  const freq = frequencias(DISK);
  const repetidosNoDisco = [...freq.entries()].filter(([, c]) => c >= 2).map(([s]) => s).sort();
  assert.deepEqual(repetidosNoDisco, [...CARIMBOS_REPETIDOS].sort(), "conjunto congelado == carimbos repetidos do disco");
  const dirsRepetidos = DISK.filter((name) => (freq.get(name.slice(0, 14)) ?? 0) >= 2);
  assert.deepEqual(dirsRepetidos, NOMES_CONGELADOS, "nomes do disco com carimbo repetido == nomes congelados (por nome exato, não por contagem)");
  assert.equal(
    createHash("sha256").update(JSON.stringify(NOMES_CONGELADOS)).digest("hex"),
    NOMES_CONGELADOS_SHA,
    "sha256 da lista congelada == literal (M6/M7 mexem na lista e quebram aqui)",
  );
  assert.ok(DISK.length >= 276, `total ${DISK.length} não pode ter encolhido abaixo da baseline 276`);

  // (2) Baseline verde: o guard sobre o disco real não tem NENHUMA violação G8 (outras regras — p.ex. G6 — são alheias
  // à CA-08 e têm o seu próprio teste).
  const real = auditMigrationsDir(REPO_MIGRATIONS_DIR);
  assert.deepEqual(
    real.violations.filter((v: Violation) => v.rule === "G8"),
    [],
    "o guard não pode acusar G8 no histórico real (23 carimbos / 71 nomes congelados e íntegros)",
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
      repetidosExatos: exatosDe("20261218200000"),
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

  // (6b) EM-MF-R1 EM.5 / M6: um 6º diretório num carimbo congelado pelo nome exato (20261130000000, que tem 5) é G8.
  // É exatamente a "porta" que o congelamento só-pelo-prefixo deixava aberta (o T-08 (5) era a única rede, e só no
  // `node --test`). Com o congelamento por nome exato, o guard acusa direto.
  const sexto = tmpMigrations({
    "20261130000000_add_branch_company_profile": "SELECT 1;",
    "20261130000000_add_charge_catalog_terms": "SELECT 1;",
    "20261130000000_add_vehicle_types": "SELECT 1;",
    "20261130000000_b_leg_m01_10_yard_fiscal_and_price_sheet": "SELECT 1;",
    "20261130000000_impound_process_documents": "SELECT 1;",
    "20261130000000_zz_ensaio": "SELECT 1;",
  });
  try {
    const r = auditMigrationsDir(sexto, {
      anteriores: [],
      repetidos: ["20261130000000"],
      repetidosExatos: exatosDe("20261130000000"),
    });
    const g8 = r.violations.filter((v: Violation) => v.rule === "G8");
    assert.equal(g8.length, 1, "o 6º diretório num carimbo congelado por nome é uma violação G8");
    assert.equal(g8[0]!.name, "20261130000000_zz_ensaio");
    assert.match(g8[0]!.detail, /congelado por nome exato/);
    // controle: só-prefixo deixaria passar — é a porta que EM.5 fecha.
    const soPrefixo = auditMigrationsDir(sexto, { anteriores: [], repetidos: ["20261130000000"], repetidosExatos: {} });
    assert.deepEqual(soPrefixo.violations.filter((v: Violation) => v.rule === "G8"), []);
  } finally {
    fs.rmSync(sexto, { recursive: true, force: true });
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
      repetidosExatos: exatosDe("20261218200000"),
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