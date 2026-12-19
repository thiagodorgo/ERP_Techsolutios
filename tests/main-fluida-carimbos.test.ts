// B-MF-1 — T-11 / carimbos sem colisão: auditoria C1/C2/C3 (pura), alocador (M4) e recusa do --recarimbar (M5).
// ZERO rede, ZERO repositório git: as funções puras de carimbos.mjs recebem tudo injetado.
//
// M3: `C3` com `<` no lugar de `<=` — carimbo IGUAL ao maior da base deixa de ser acusado.
// M4: alocador sem olhar os PRs abertos — o carimbo sai menor que o que um PR aberto usa.
// M5: `--recarimbar` aceitando diretório que está na base — a recusa não acontece.

import assert from "node:assert/strict";
import test from "node:test";

import {
  alocarCarimbo,
  auditarNovas,
  carimboUtc,
  listarNovas,
  recarimbarRecusado,
} from "../scripts/main-fluida/carimbos.mjs";

const MAX_BASE = "20261218150000_add_legacy_media_upload_progress";

test("C1: nome sem 14 dígitos iniciais → violação C1", () => {
  const v = auditarNovas({ baseNames: [], novas: ["gamba_sem_carimbo"] });
  assert.ok(v.some((x) => x.rule === "C1"), JSON.stringify(v));
});

test("C2: carimbo que já é prefixo de diretório da base → C2 (comparação contra o NOME)", () => {
  const v = auditarNovas({ baseNames: [MAX_BASE], novas: ["20261218150000_zz_ensaio"] });
  assert.ok(v.some((x) => x.rule === "C2"), JSON.stringify(v));
});

test("C2: duas migrações novas com o mesmo carimbo → C2", () => {
  const v = auditarNovas({ baseNames: [], novas: ["20270101000000_a", "20270101000000_b"] });
  assert.ok(v.some((x) => x.rule === "C2" && x.line.includes("2 migrações novas")), JSON.stringify(v));
});

test("C3: carimbo novo menor que o maior da base → C3", () => {
  const v = auditarNovas({ baseNames: [MAX_BASE], novas: ["20261218120000_zz_ensaio"] });
  assert.ok(v.some((x) => x.rule === "C3"), JSON.stringify(v));
});

test("M3 âncora: carimbo IGUAL ao maior da base → C3 (trocar <= por < deixa este vermelho)", () => {
  const v = auditarNovas({ baseNames: [MAX_BASE], novas: ["20261218150000_zz_ensaio"] });
  assert.ok(v.some((x) => x.rule === "C3"), `esperava C3 na igualdade, veio ${JSON.stringify(v)}`);
});

test("M4 âncora: alocador deve olhar os PRs abertos (ignorar deixa este vermelho)", () => {
  const carimbo = alocarCarimbo({
    agora: Date.UTC(2026, 11, 1, 0, 0, 0),
    maxMain: "20261201120000",
    prasMax: ["20261215000000"],
  });
  assert.equal(carimbo, "20261215000001");
});

test("M5 âncora: --recarimbar recusa diretório que já existe na base", () => {
  const r = recarimbarRecusado("20261218150000_add_legacy_media_upload_progress", [MAX_BASE]);
  assert.equal(r.recusado, true);
});

test("M5 controle: diretório novo não recusado para recarimbrar", () => {
  const r = recarimbarRecusado("20261218150000_zz_ensaio", [MAX_BASE]);
  assert.equal(r.recusado, false);
});

test("alocador: relógio UTC ao segundo vence quando base e PRs são antigos", () => {
  assert.equal(carimboUtc(Date.UTC(2026, 11, 19, 9, 8, 7)), "20261219090807");
  const carimbo = alocarCarimbo({ agora: Date.UTC(2026, 11, 19, 9, 8, 7), maxMain: "20261201120000", prasMax: [] });
  assert.equal(carimbo, "20261219090807");
});

test("listarNovas: novas = disco − base", () => {
  assert.deepEqual(listarNovas(["a", "b"], ["a", "b", "c"]), ["c"]);
});