// B-LEG-M12-11 — CEP pelo ViaCEP (emenda ENDERECO-E-CEP). Smoke do cadastro da FILIAL (a empresa
// legada = filial, D-M02-7): digitar o CEP preenche logradouro, bairro, cidade, UF e IBGE; CEP
// inválido dá erro claro; ViaCEP fora do ar não trava o cadastro (fallback manual). Provedor falso
// via `globalThis.fetch`, sem chamada real.

import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { BranchFormModal } = await import("../src/modules/registry/branches/components/BranchFormModal");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async () => {
  for (let step = 0; step < 8; step += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const CEP_SE = {
  cep: "01001000",
  logradouro: "Praça da Sé",
  complemento: "",
  bairro: "Sé",
  cidade: "São Paulo",
  uf: "SP",
  ibge: "3550308",
} as const;

function json(status: number, data: unknown) {
  return new Response(JSON.stringify(status >= 400 ? { error: data } : { data }), { status, headers: { "content-type": "application/json" } });
}

let cleanup: (() => Promise<void>) | null = null;
after(async () => {
  if (cleanup) await cleanup();
});

async function mountForm(fetchImpl: typeof fetch) {
  if (cleanup) await cleanup();
  globalThis.fetch = fetchImpl;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(React.createElement(BranchFormModal as never, { branch: null, context: {}, onClose: () => undefined, onSaved: () => undefined }));
  });
  await settle();
  const unmount = async () => {
    cleanup = null;
    await act(async () => root.unmount());
    container.parentNode?.removeChild(container);
  };
  cleanup = unmount;
  return { container, unmount };
}

function button(container: MiniDomElement, label: string) {
  return elements(container, (element) => element.localName === "button").find((element) => text(element).includes(label));
}

function control(container: MiniDomElement, label: string) {
  const field = elements(container, (element) => element.localName === "label" && text(element).includes(label))[0];
  return field ? elements(field, (element) => element.localName === "input")[0] as MiniDomElement | undefined : undefined;
}

async function change(element: MiniDomElement, value: string) {
  await act(async () => {
    (propsOf(element).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } });
  });
  await settle();
}

test("CEP válido preenche logradouro, bairro, cidade, UF e IBGE na filial", async () => {
  const page = await mountForm((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/geo/cep/01001000")) return json(200, CEP_SE);
    return json(599, { code: "sem_fixture" });
  }) as typeof fetch);
  try {
    await change(control(page.container, "CEP")!, "01001-000");
    await act(async () => button(page.container, "Buscar")!.click());
    await settle();
    assert.equal(String(propsOf(control(page.container, "Logradouro")!).value), "Praça da Sé");
    assert.equal(String(propsOf(control(page.container, "Bairro")!).value), "Sé");
    assert.equal(String(propsOf(control(page.container, "Cidade")!).value), "São Paulo");
    assert.equal(String(propsOf(control(page.container, "Código IBGE")!).value), "3550308");
    assert.equal(String(propsOf(control(page.container, "UF")!).value), "SP");
    assert.match(text(page.container), /Endereço preenchido pelo CEP/);
  } finally { await page.unmount(); }
});

test("CEP inválido mostra erro claro", async () => {
  const page = await mountForm((async () => json(599, { code: "sem_fixture" })) as typeof fetch);
  try {
    await change(control(page.container, "CEP")!, "123");
    await act(async () => button(page.container, "Buscar")!.click());
    await settle();
    assert.match(text(page.container), /Informe um CEP com 8 dígitos/);
  } finally { await page.unmount(); }
});

test("CEP não encontrado mostra erro claro sem travar", async () => {
  const page = await mountForm((async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/geo/cep/")) return json(404, { code: "CEP_NOT_FOUND", reason: "cep_not_found", message: "CEP não encontrado." });
    return json(599, { code: "sem_fixture" });
  }) as typeof fetch);
  try {
    await change(control(page.container, "CEP")!, "01001000");
    await act(async () => button(page.container, "Buscar")!.click());
    await settle();
    assert.match(text(page.container), /CEP não encontrado\. Digite o endereço manualmente/);
  } finally { await page.unmount(); }
});

test("ViaCEP fora do ar não trava: endereço segue editável à mão", async () => {
  const page = await mountForm((async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/geo/cep/")) return json(503, { code: "CEP_UNAVAILABLE", reason: "cep_provider_unavailable", message: "Não foi possível consultar o CEP agora." });
    return json(599, { code: "sem_fixture" });
  }) as typeof fetch);
  try {
    await change(control(page.container, "CEP")!, "01001000");
    await act(async () => button(page.container, "Buscar")!.click());
    await settle();
    assert.match(text(page.container), /Não foi possível consultar o CEP agora\. Digite o endereço manualmente/);
    const street = control(page.container, "Logradouro")!;
    await change(street, "Rua Manual");
    assert.equal(String(propsOf(street).value), "Rua Manual", "o campo continua editável com o provedor fora do ar");
  } finally { await page.unmount(); }
});
