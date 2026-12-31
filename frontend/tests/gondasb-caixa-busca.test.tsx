import assert from "node:assert/strict";
import test from "node:test";
import { act, idle, mountPage, movement, day, ok, refusal, callsTo, COUNTER } from "./helpers/caixa-page";
import { elements } from "./helpers/mini-dom";
const { findPaletteItems } = await import("../src/components/command-palette/sources");
test("caixa: busca de placa só na barra lateral e resultado abre o lançamento", async () => {
  const view = await mountPage({ routes: { "GET /yard-cash-sessions/movements": () => ok(day([movement()])) } });
  try {
    assert.equal(elements(view.container, (e) => e.localName === "input" && e.getAttribute("type") === "search").length, 0);
    const results = await findPaletteItems("EXE1A11");
    assert.equal(results.length, 1);
    await act(async () => results[0]!.open()); await idle();
    assert.equal(callsTo("GET /yard-cash-sessions/movements").at(-1)?.query.get("search"), "EXE1A11");
    assert.equal(elements(view.container, (e) => e.getAttribute("data-row-key") === "m-1")[0]?.getAttribute("aria-expanded"), "true");
  } finally { await view.unmount(); }
});
test("caixa: leitura recusada não registra busca da tela", async () => {
  const view = await mountPage({ routes: { "GET /yard-cash-sessions/movements": () => refusal(403, "Sem acesso") } });
  try {
    const before = callsTo("GET /yard-cash-sessions/movements").length;
    assert.deepEqual(await findPaletteItems("EXE1A11"), []);
    assert.equal(callsTo("GET /yard-cash-sessions/movements").length, before);
  } finally { await view.unmount(); }
});

test("caixa: sem uma chave da rota a busca não aparece, mesmo com dublê retornando dados", async () => {
  for (const missing of ["charging:settle", "screen:impound_settlement", "screen:patios.cash"]) {
    const view = await mountPage({ permissions: COUNTER.filter((key) => key !== missing) });
    try {
      const before = callsTo("GET /yard-cash-sessions/movements").length;
      assert.deepEqual(await findPaletteItems("EXE1A11"), [], missing);
      assert.equal(callsTo("GET /yard-cash-sessions/movements").length, before, missing);
    } finally { await view.unmount(); }
  }
});

test("caixa: a leitura de processos não é requisito adicional da busca do caixa", async () => {
  const view = await mountPage({ permissions: COUNTER.filter((key) => key !== "impound:read") });
  try { assert.equal((await findPaletteItems("EXE1A11")).length, 1); }
  finally { await view.unmount(); }
});
