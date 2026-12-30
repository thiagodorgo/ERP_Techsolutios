import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-MARCA-LOGIN-SIDEBAR (fatia L) e B-CONFIGURACOES-USUARIO (F3) — os esquemas do sistema (Grafite, Branca, Preta e Azul-marinho): a guarda e o seletor.
//   T-L16 valor inválido ou ausente na guarda do aparelho = Grafite;
//   T-L17 (a) o `theme.boot` aplica a chave do aparelho sem usuário; (b) escolher no menu grava as duas chaves; (c) o menu,
//         ao montar, copia a pessoal para a do aparelho SÓ SE ela existir; (d) nada é gravado em chave `techsol.aparencia.`;
//   T-L19 o seletor tem "Grafite", "Branca", "Preta" e "Azul-marinho", sem "(aprovada)", e marca a cor em uso;
//   T-L21 os 4 controles de cor têm 44 px de altura mínima, recebem foco por Tab e mudam por seta.
// A escolha da cor é feita em Minhas configurações (testes b-config-usuario-*); aqui fica o armazenamento e o boot.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const { syncPersonalThemeColor } = await import("../src/modules/appearance");
const React = await import("react");
// O boot entra sob demanda, dentro de cada caso: sem o arquivo, cada caso falha por si (e não o arquivo inteiro).
const bootThemeColor = async () => (await import("../src/modules/appearance/theme.boot")).bootThemeColor();

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};

const DEVICE_KEY = "techsol.tema.dispositivo";
const USER_ID = "u-tema-1";
const PERSONAL_KEY = `techsol.tema.${USER_ID}`;

const theme = () => dom.doc.documentElement.getAttribute("data-tema");

function freshTerrain() {
  dom.storage.clear();
  dom.doc.documentElement.removeAttribute("data-tema");
}

test("T-L16 valor inválido ou ausente na guarda do aparelho = Grafite", async () => {
  freshTerrain();
  assert.equal(await bootThemeColor(), "grafite", "ausente");
  assert.equal(theme(), "grafite");
  for (const invalid of ["roxa", "", "GRAFITE", "branca ", "null"]) {
    dom.storage.set(DEVICE_KEY, invalid);
    assert.equal(await bootThemeColor(), "grafite", `inválido: ${JSON.stringify(invalid)}`);
    assert.equal(theme(), "grafite");
  }
  dom.storage.set(DEVICE_KEY, "preta");
  assert.equal(await bootThemeColor(), "preta", "controle: um valor válido vale");
  assert.equal(theme(), "preta");
});

test("T-L17 a guarda: o boot sem usuário e a cópia na entrada só com chave pessoal, e nada em techsol.aparencia.", async () => {
  // (a) o boot aplica a chave do aparelho sem usuário, e não grava nada.
  freshTerrain();
  dom.storage.set(DEVICE_KEY, "branca");
  assert.equal(await bootThemeColor(), "branca");
  assert.equal(theme(), "branca", "(a) o data-tema do elemento raiz vem da chave do aparelho");
  assert.deepEqual([...dom.storage.keys()], [DEVICE_KEY], "(a) o boot só lê");

  // (c) sem chave pessoal, a entrada não grava nada: a cor do aparelho fica (B-CONFIGURACOES-USUARIO F5: quem copia é o
  // shell, na entrada; a escolha é feita em Minhas configurações).
  freshTerrain();
  dom.storage.set(DEVICE_KEY, "preta");
  dom.doc.documentElement.setAttribute("data-tema", "preta");
  assert.equal(syncPersonalThemeColor(USER_ID), null);
  assert.equal(dom.storage.get(DEVICE_KEY), "preta", "(c) sem chave pessoal, a do aparelho não muda");
  assert.equal(dom.storage.has(PERSONAL_KEY), false, "(c) e nenhuma chave pessoal nasce");

  // (c) com chave pessoal, a entrada aplica a pessoal e a copia para a do aparelho.
  dom.storage.set(PERSONAL_KEY, "branca");
  assert.equal(syncPersonalThemeColor(USER_ID), "branca");
  assert.equal(dom.storage.get(DEVICE_KEY), "branca", "(c) a pessoal é copiada para a do aparelho");
  assert.equal(theme(), "branca", "(c) e aplicada");
  assert.match(readFileSync(new URL("../src/modules/account/useAccountShell.ts", import.meta.url), "utf8"), /syncPersonalThemeColor\(userId\)/, "os dois shells chamam na entrada");

  // (d) a cor nunca mora na chave da aparência por tela.
  assert.deepEqual([...dom.storage.keys()].filter((key) => key.startsWith("techsol.aparencia.")), [], "(d) nada em techsol.aparencia.");
});
