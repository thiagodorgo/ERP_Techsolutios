import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { all, button, dialog, field, FINANCE, mount, plain, press, submit, writes } from "./helpers/finance-live";
import { elements, propsOf } from "./helpers/mini-dom";

// B-LEG-M04-07 (07c) — os pop-ups de cadastro do Financeiro são deitados e as ações nunca somem. Aqui se confere a
// estrutura e a regra de estilo; a medida em pixels fica para a conferência visual no navegador.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const css = readFileSync(fileURLToPath(new URL("../src/styles/app.css", import.meta.url)), "utf8");

test("07c popups cabem em paisagem com ações visíveis", async () => {
  const large = /\.ui-modal--lg \{([^}]*)\}/.exec(css)![1];
  assert.match(large, /width: min\(1180px, 96vw\)/);
  assert.match(large, /max-height: 92vh/);

  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=pag" });
  await press(button(container, "Nova conta a pagar"));
  const box = dialog(container)!;
  assert.ok(elements(container, (el) => /\bui-modal--lg\b/.test(el.getAttribute("class") ?? "")).length === 1, "janela na largura grande");
  const styled = (prop: string) => elements(box, (el) => Boolean((propsOf(el).style as Record<string, unknown> | undefined)?.[prop]));
  assert.ok(styled("gridTemplateColumns").some((el) => (propsOf(el).style as Record<string, string>).gridTemplateColumns === "repeat(3, minmax(0, 1fr))"), "campos em três colunas");
  const footer = styled("position").find((el) => (propsOf(el).style as Record<string, string>).position === "sticky")!;
  assert.equal((propsOf(footer).style as Record<string, unknown>).bottom, 0);
  assert.deepEqual(all(footer, "button").map((el) => plain(el).trim()), ["Cancelar", "Salvar e lançar outra", "Lançar conta a pagar"]);

  // Sem nome, o formulário não envia nada e diz o que falta.
  await submit(field(box, "Nova conta a pagar"));
  assert.match(plain(box), /Escolha o fornecedor ou escreva quem recebe\./);
  await unmount();

  const accounts = await mount(FinanceiroPage, { url: "/finance?aba=contas", permissions: FINANCE });
  await press(all(accounts.container, "button").find((el) => plain(el).trim() === "Nova conta"));
  await submit(all(dialog(accounts.container)!, "form")[0]);
  assert.match(plain(dialog(accounts.container)!), /Dê um nome à conta\./);
  assert.equal(writes().length, 0);
  await accounts.unmount();
});
