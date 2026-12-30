import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

import { elements, installMiniDom, type MiniDomElement, type MiniDomNode } from "../frontend/tests/helpers/mini-dom.js";

const payer = {
  payerName: "Pessoa de Exemplo", payerDocument: "52998224725", phone: "11900000000",
  postalCode: "01001000", street: "Rua de Exemplo", number: "10", complement: "",
  neighborhood: "Centro", city: "São Paulo", state: "SP",
};
const dossier = {
  status: "ACTIVE_CUSTODY", statusLabel: "Em custódia", yardPublicName: "Pátio de Exemplo",
  yardPublicAddress: null, enteredAt: null, vehicle: { brand: null, model: null, color: null, year: null },
  charges: { items: [], totalDueLabel: "Sem débitos" }, deadlines: [], requirements: [],
  photos: { sets: [], availabilityLabel: "Sem fotos" },
};
const entry = fileURLToPath(new URL("../portals/owner-portal/src/main.ts", import.meta.url));

test("T-18/T-19/T-22/T-24: consulta mostra iniciais e a janela envia os dados ao cadastro do pagador sem perder campos no erro", async () => {
  const { doc, win } = installMiniDom();
  const createElement = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const element = createElement(tag);
    Object.defineProperty(element, "isConnected", { get: () => doc.contains(element) });
    return Object.assign(element, {
      append(...children: MiniDomNode[]) { for (const child of children) element.appendChild(child); },
      replaceChildren(...children: MiniDomNode[]) {
        element.textContent = "";
        for (const child of children) element.appendChild(child);
      },
      remove() { element.parentNode?.removeChild(element); },
      showModal() { element.setAttribute("open", ""); },
      close() {
        element.removeAttribute("open");
        for (const listener of element.listeners.get("close") ?? []) listener({});
      },
    });
  };
  const app = doc.body.appendChild(doc.createElement("div"));
  app.setAttribute("data-test-app", "");
  doc.querySelector = (selector) => selector === "#app" ? app : null;

  class WorkerDouble {
    onmessage?: (event: { data: { ok: boolean; solution: string } }) => void;
    postMessage(): void { this.onmessage?.({ data: { ok: true, solution: "prova-sintetica" } }); }
    terminate(): void {}
  }

  let attempts = 0;
  let lookups = 0;
  const respond = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });
  const fetchDouble = async (url: string, options: RequestInit) => {
    if (url.endsWith("/challenge")) return respond({ challengeId: "desafio-teste", salt: "teste", difficulty: 1 });
    if (url.endsWith("/lookup")) {
      assert.deepEqual(JSON.parse(String(options.body)), {
        plate: "TST1A23", ownerDocument: "12345678901", challengeId: "desafio-teste", solution: "prova-sintetica",
      });
      lookups++;
      return respond({
        found: true, process: { ownerNameMasked: lookups === 1 ? "P. E." : null, ownerName: "Proprietário reservado" },
        session: "sessao-sintetica-" + lookups,
      });
    }
    assert.equal((options.headers as Record<string, string>).authorization, "Bearer sessao-sintetica-" + lookups);
    if (url.endsWith("/dossier")) return respond(dossier);
    // Pagamento desligado no servidor: a rota não existe e a jornada segue igual.
    if (/\/portal\/v1\/owner\/payment-(intent|projection)/.test(url)) return respond({}, 404);
    assert.equal(url, "/portal/v1/owner/payer");
    assert.deepEqual(JSON.parse(String(options.body)), payer);
    attempts++;
    return attempts === 1 ? respond({}, 503) : respond({ received: true });
  };

  const bundle = await build({
    entryPoints: [entry], bundle: true, write: false, format: "iife",
    loader: { ".css": "empty" }, define: { "import.meta.url": JSON.stringify("file:///portal/main.js") },
  });
  runInNewContext(bundle.outputFiles[0]!.text, { document: doc, window: win, navigator: win.navigator, fetch: fetchDouble, URL, URLSearchParams, AbortController, location: { hash: "", pathname: "/", search: "" }, Worker: WorkerDouble });

  const find = (predicate: (el: MiniDomElement) => boolean) => {
    const item = elements(app, predicate)[0];
    assert.ok(item, "elemento da jornada ausente");
    return item;
  };
  const control = (name: string) => find((el) => (el as MiniDomElement & { name?: string }).name === name);
  const tag = (name: string) => find((el) => el.localName === name);
  const submit = (form: MiniDomElement) => {
    for (const listener of form.listeners.get("submit") ?? []) listener({ preventDefault() {} });
  };
  const click = (label: string) => {
    const button = find((el) => el.localName === "button" && el.textContent === label);
    (button as MiniDomElement & { onclick: () => void }).onclick();
    return button;
  };

  control("plate").value = "TST1A23";
  control("ownerDocument").value = "12345678901";
  submit(tag("form"));
  await setImmediate();
  assert.match(app.textContent, /Proprietário\s*P\. E\./);
  assert.doesNotMatch(app.textContent, /Proprietário reservado|12345678901/);

  const opener = find((el) => el.localName === "button" && el.textContent === "Informar quem vai pagar");
  opener.focus();
  click("Informar quem vai pagar");
  click("Cancelar");
  assert.equal(doc.activeElement, opener);
  click("Informar quem vai pagar");
  const dialog = tag("dialog");
  assert.ok(dialog.hasAttribute("open"));
  assert.equal(dialog.getAttribute("aria-labelledby"), "payer-title");
  submit(tag("form"));
  assert.equal(doc.activeElement, control("payerName"));
  for (const [name, value] of Object.entries(payer)) control(name).value = value;
  submit(tag("form"));
  await setImmediate();
  assert.equal(attempts, 1);
  assert.equal(control("payerName").value, payer.payerName);
  assert.equal(control("postalCode").value, payer.postalCode);
  assert.match(app.textContent, /Tente novamente/i);
  submit(tag("form"));
  await setImmediate();
  assert.equal(attempts, 2);
  assert.match(app.textContent, /Dados do pagador salvos/);
  assert.ok(!doc.contains(opener));

  click("Voltar aos dados");
  await setImmediate();
  click("Nova consulta");
  control("plate").value = "TST1A23";
  control("ownerDocument").value = "12345678901";
  submit(tag("form"));
  await setImmediate();
  assert.equal(lookups, 2);
  assert.match(app.textContent, /Pátio de Exemplo/);
  assert.doesNotMatch(app.textContent, /P\. E\.|Proprietário reservado/);
});
