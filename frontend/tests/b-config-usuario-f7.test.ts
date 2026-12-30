import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { APPEARANCE_SCREENS, READY_SCREENS } from "../src/modules/appearance/appearance.registry";
import { resolveAppearance, SCREEN_DEFAULT_APPEARANCE } from "../src/modules/appearance/appearance.storage";

// B-CONFIGURACOES-USUARIO (F7) — CA-13: Credenciais da autoridade fica com um desenho só (os três eram a mesma tela) e nada
// muda nas outras telas, que continuam com a escolha de cada pessoa até as funções delas serem levadas.

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const GONE = "credenciais-autoridade";

test("F7: Credenciais da autoridade não é oferecida no menu, não tem padrão próprio e nenhum código lê a escolha", () => {
  assert.equal(APPEARANCE_SCREENS.some((screen) => screen.key === GONE), false, "fora do menu de aparência");
  assert.equal(Object.hasOwn(SCREEN_DEFAULT_APPEARANCE, GONE), false, "sem padrão próprio");
  const readers = (readdirSync(SRC, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file))
    .filter((file) => new RegExp(`useScreenAppearance\\(\\s*["'\`]${GONE}`).test(readFileSync(join(SRC, file), "utf8")));
  assert.deepEqual(readers, []);
});

// B-CONFIGURACOES-USUARIO (F5/D1): tela pronta sai da escolha; as demais seguem com as três e com a escolha de cada um.
test("F7: telas prontas saíram da escolha; as outras seguem com as três opções e com a escolha que a pessoa já tinha", () => {
  for (const key of Object.keys(READY_SCREENS)) assert.equal(APPEARANCE_SCREENS.some((screen) => screen.key === key), false, `${key}: pronta não se escolhe`);
  assert.equal(APPEARANCE_SCREENS.length + Object.keys(READY_SCREENS).length, 23);
  assert.equal(READY_SCREENS["troca-senha"], "A");
  for (const screen of APPEARANCE_SCREENS) {
    assert.deepEqual(screen.options.map((option) => option.value), ["A", "B", "C"], screen.key);
    assert.equal(resolveAppearance({ [screen.key]: "C", [GONE]: "A" }, screen.key), "C", `${screen.key}: escolha antiga mantida`);
  }
});

test("F7: Minha assinatura conserva B e retira as duas variantes antigas", () => {
  const folder = join(SRC, "modules/settings/subscription/components");
  const variants = readdirSync(folder).filter((name) => /^MySubscriptionView[ABC]\.tsx$/.test(name));
  assert.deepEqual(variants, ["MySubscriptionViewB.tsx"]);
  assert.equal(READY_SCREENS["minha-assinatura"], "B");
});

// F7 — tela pronta tem um arquivo de desenho só: o da letra que ficou. Os outros saíram do repositório.
test("F7: nenhuma tela guarda desenho que não abre mais", () => {
  const views = new Map<string, string[]>();
  for (const file of (readdirSync(SRC, { recursive: true }) as string[]).map((name) => name.replace(/\\/g, "/"))) {
    const match = /^(.*\/)?(\w+)View([ABC])\.tsx$/.exec(file);
    if (match) views.set(match[2]!, [...(views.get(match[2]!) ?? []), match[3]!]);
  }
  assert.ok(views.size >= 8, "a varredura achou as telas");
  assert.deepEqual([...views].filter(([, letters]) => letters.length > 1), []);
  const kept: Readonly<Record<string, string>> = {
    Dashboard: "dashboard", Cheques: "cheques", FiscalDocuments: "documentos-fiscais", Financeiro: "financeiro", Fechamento: "fechamento",
    BillingOps: "platform-billing", CloudBilling: "platform-cloud-billing", WorkOrders: "ordens-de-servico",
  };
  for (const [view, screen] of Object.entries(kept)) assert.deepEqual(views.get(view), [READY_SCREENS[screen as keyof typeof READY_SCREENS]], view);
});
