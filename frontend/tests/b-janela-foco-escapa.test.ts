import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installModalFocusGuard } from "../src/lib/modal-focus";

// B-JANELA-FOCO-ESCAPA — só a parte do DOM que a guarda usa. O navegador de verdade confere em `tests/e2e/janela-foco.spec.ts`.

type Extra = Partial<{ tabIndex: number; disabled: boolean; hidden: boolean; type: string; name: string; checked: boolean }>;

class El {
  readonly localName: string;
  readonly tabIndex: number;
  readonly type?: string;
  readonly name?: string;
  readonly checked?: boolean;
  readonly form = null;
  readonly children: El[];
  constructor(readonly page: Page, readonly id: string, tag: string, private readonly extra: Extra = {}, children: El[] = []) {
    this.localName = tag;
    this.tabIndex = extra.tabIndex ?? 0;
    this.type = extra.type;
    this.name = extra.name;
    this.checked = extra.checked;
    this.children = children;
  }
  querySelectorAll(): El[] {
    return this.children;
  }
  contains(other: unknown): boolean {
    return other === this || this.children.includes(other as El);
  }
  matches(): boolean {
    return this.extra.disabled === true;
  }
  getClientRects(): unknown[] {
    return this.extra.hidden ? [] : [{}];
  }
  focus(): void {
    this.page.activeElement = this;
  }
}

class Page {
  activeElement: El | null = null;
  dialogs: El[] = [];
  listeners: Array<(event: unknown) => void> = [];
  querySelectorAll(selector: string): El[] {
    assert.equal(selector, '[aria-modal="true"]');
    return this.dialogs;
  }
  addEventListener(_type: string, listener: (event: unknown) => void): void {
    this.listeners.push(listener);
  }
  removeEventListener(_type: string, listener: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((current) => current !== listener);
  }
  /** Devolve se a guarda segurou a tecla. Sem segurar, quem anda é o navegador. */
  press(event: { key?: string; shiftKey?: boolean; defaultPrevented?: boolean } = {}): boolean {
    let held = false;
    for (const listener of this.listeners) {
      listener({ key: "Tab", shiftKey: false, defaultPrevented: false, ...event, preventDefault: () => (held = true) });
    }
    return held;
  }
}

function setup() {
  const page = new Page();
  const uninstall = installModalFocusGuard(page as unknown as Document);
  const el = (id: string, tag = "button", extra: Extra = {}, children: El[] = []) => new El(page, id, tag, extra, children);
  return { page, el, uninstall };
}

test("com a janela aberta o Tab gira entre a primeira e a última parada, nos dois sentidos", () => {
  const { page, el } = setup();
  const [first, middle, last] = [el("fechar"), el("nome", "input"), el("salvar")];
  page.dialogs = [el("janela", "section", { tabIndex: -1 }, [el("oculto", "button", { hidden: true }), first, middle, last, el("desligado", "button", { disabled: true }), el("fora-do-tab", "div", { tabIndex: -1 })])];

  last.focus();
  assert.equal(page.press(), true);
  assert.equal(page.activeElement, first);
  assert.equal(page.press({ shiftKey: true }), true);
  assert.equal(page.activeElement, last);
  middle.focus();
  assert.equal(page.press(), false, "no meio da janela o navegador anda sozinho");
});

test("o foco que ficou no botão do fundo entra na janela no primeiro Tab", () => {
  const { page, el } = setup();
  const [first, last] = [el("fechar"), el("salvar")];
  page.dialogs = [el("janela", "section", { tabIndex: -1 }, [first, last])];
  const opener = el("abrir");
  opener.focus();
  page.press();
  assert.equal(page.activeElement, first);
  opener.focus();
  page.press({ shiftKey: true });
  assert.equal(page.activeElement, last);
});

test("a última parada pode ser um grupo de opções: vale a marcada", () => {
  const { page, el } = setup();
  const first = el("fechar");
  const marked = el("sim", "input", { type: "radio", name: "resposta", checked: true });
  page.dialogs = [el("janela", "section", { tabIndex: -1 }, [first, marked, el("nao", "input", { type: "radio", name: "resposta" })])];
  marked.focus();
  assert.equal(page.press(), true);
  assert.equal(page.activeElement, first);
});

test("com duas janelas, o Tab fica na de cima; janela que não está à vista não conta", () => {
  const { page, el } = setup();
  const below = el("salvar-de-baixo");
  const above = el("salvar-de-cima");
  page.dialogs = [
    el("baixo", "section", { tabIndex: -1 }, [below]),
    el("cima", "section", { tabIndex: -1 }, [above]),
    el("so-para-impressao", "section", { hidden: true }, [el("x")]),
  ];
  below.focus();
  page.press();
  assert.equal(page.activeElement, above);
});

test("janela sem nada para focar segura o Tab; sem janela, com outra tecla ou já tratado, a guarda não age", () => {
  const { page, el, uninstall } = setup();
  const behind = el("fundo");
  behind.focus();
  assert.equal(page.press(), false);
  page.dialogs = [el("janela", "section", { tabIndex: -1 })];
  assert.equal(page.press(), true);
  assert.equal(page.activeElement, behind);
  assert.equal(page.press({ key: "Enter" }), false);
  assert.equal(page.press({ defaultPrevented: true }), false);
  uninstall();
  assert.equal(page.listeners.length, 0);
});

test("o sistema liga a guarda ao abrir", () => {
  assert.match(readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8"), /^installModalFocusGuard\(document\);$/m);
});
