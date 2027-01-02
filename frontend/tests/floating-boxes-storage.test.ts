import assert from "node:assert/strict";
import test from "node:test";

import { boxesStorageKey, clearStoredBoxes, readStoredBoxes, writeStoredBoxes } from "../src/components/floating-boxes/floating-boxes.storage";
import { installMiniDom } from "./helpers/mini-dom";

const dom = installMiniDom();
const ids = ["a", "b"];

test("T-05 armazenamento: chave por usuário e organização, lixo e bloqueio", () => {
  const key = boxesStorageKey("org-1", "user-1")!;
  assert.equal(key, "erp.mapa.caixas.v1.org-1.user-1");
  assert.notEqual(key, boxesStorageKey("org-1", "user-2"));
  assert.notEqual(key, boxesStorageKey("org-2", "user-1"));
  assert.equal(boxesStorageKey("org-1", undefined), null);
  assert.equal(boxesStorageKey(undefined, "user-1"), null);

  writeStoredBoxes(key, { a: { ax: "r", ay: "b", x: 20, y: 30, min: true, movida: true } });
  assert.deepEqual(readStoredBoxes(key, ids), { a: { ax: "r", ay: "b", x: 20, y: 30, min: true, movida: true } });
  assert.deepEqual(readStoredBoxes(boxesStorageKey("org-1", "user-2"), ids), {});
  clearStoredBoxes(key);
  assert.deepEqual(readStoredBoxes(key, ids), {});

  // Lixo: nada além do esperado sobrevive.
  dom.storage.set(key, "{quebrado");
  assert.deepEqual(readStoredBoxes(key, ids), {});
  dom.storage.set(key, JSON.stringify({ a: { ax: "z", ay: "t", x: "1", y: 2, min: "sim", nome: "x" }, c: { min: true } }));
  assert.deepEqual(readStoredBoxes(key, ids), { a: {} });

  // Bloqueio do navegador: lê o padrão e não quebra ao gravar.
  const blocked = () => { throw new Error("bloqueado"); };
  Object.assign(dom.win, { localStorage: { getItem: blocked, setItem: blocked, removeItem: blocked } });
  assert.deepEqual(readStoredBoxes(key, ids), {});
  writeStoredBoxes(key, { a: { min: true } });
  clearStoredBoxes(key);
});
