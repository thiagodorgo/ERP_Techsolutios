import assert from "node:assert/strict";
import test from "node:test";

import { fire, mount, run, dom } from "./helpers/floating-boxes-harness";

const KEY = "erp.mapa.caixas.v1.org.user";
const state = (screen: Awaited<ReturnType<typeof mount>>, id: string) => screen.bar(id).getAttribute("data-state");

test("T-06 barra: coberta, aberta, minimizada, fechada e restaurar", async () => {
  dom.storage.clear();
  const screen = await mount();
  assert.equal(state(screen, "lista"), "aberta");
  assert.equal(screen.bar("lista").getAttribute("aria-label"), "lista, aberta");

  // Coberta: o clique traz à frente, sem fechar.
  await run(() => { screen.api().nudge("lista", 1, 1, true); });
  await run(() => screen.api().front("equipe"));
  await fire(screen.bar("lista"), "onClick");
  assert.equal(state(screen, "lista"), "aberta");
  assert.ok(screen.api().boxes.lista.z > screen.api().boxes.equipe.z);
  // Na frente: fecha.
  await fire(screen.bar("lista"), "onClick");
  assert.equal(state(screen, "lista"), "fechada");
  // Fechada: abre.
  await fire(screen.bar("lista"), "onClick");
  assert.equal(state(screen, "lista"), "aberta");
  // Minimizada: abre.
  await fire(screen.button("Minimizar lista"), "onClick");
  assert.equal(state(screen, "lista"), "minimizada");
  assert.equal(screen.button("Expandir lista").getAttribute("aria-expanded"), "false");
  await fire(screen.bar("lista"), "onClick");
  assert.equal(state(screen, "lista"), "aberta");

  // Restaurar: volta ao padrão e apaga a escolha, sem fechar o que a tela mantém aberto.
  await run(() => screen.api().open("painel"));
  await fire(screen.button("Restaurar posições"), "onClick");
  assert.equal(state(screen, "painel"), "aberta");
  assert.deepEqual([screen.api().boxes.lista.ax, screen.api().boxes.lista.x, screen.api().boxes.lista.movida], ["l", 12, false]);
  assert.equal(dom.storage.get(KEY), undefined);
  await screen.unmount();
});

test("T-07 despacho: recolhe e devolve as caixas cobertas", async () => {
  dom.storage.clear();
  const screen = await mount();
  await run(() => screen.api().open("painel"));
  assert.equal(state(screen, "equipe"), "minimizada");
  assert.equal(state(screen, "lista"), "aberta", "o que não é coberto fica aberto");
  // Recolher por causa do despacho não vira escolha da pessoa.
  assert.equal(JSON.parse(dom.storage.get(KEY)!).equipe.min, false);
  await run(() => screen.api().close("painel"));
  assert.equal(state(screen, "equipe"), "aberta");

  // Caixa que a pessoa moveu fica como está.
  await run(() => { screen.api().nudge("equipe", -1, 0, false); });
  await run(() => screen.api().open("painel"));
  assert.equal(state(screen, "equipe"), "aberta");
  await screen.unmount();

  // Nasce fechado mesmo tendo ficado aberto.
  const again = await mount();
  assert.equal(state(again, "painel"), "fechada");
  await again.unmount();
});
