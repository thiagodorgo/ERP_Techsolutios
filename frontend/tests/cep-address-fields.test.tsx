import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { CepAddressFields } from "../src/components/patterns/CepAddressFields";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

test("endereço padrão permite completar número e complemento", () => {
  const html = renderToString(<CepAddressFields />);
  assert.match(html, /id="address-numero"/);
  assert.match(html, />Número</);
  assert.match(html, /id="address-complemento"/);
});

test("T-U-05: CEP entrega cidade, UF e IBGE e mantém o trio editável quando a consulta falha", async (t) => {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const pathname = new URL(String(input), "http://localhost").pathname;
    switch (pathname.slice(pathname.lastIndexOf("/geo/cep/"))) {
      case "/geo/cep/01001000":
        return Response.json({ data: {
          cep: "01001000", logradouro: "Praça da Sé", complemento: "", bairro: "Sé",
          cidade: "São Paulo", uf: "SP", ibge: "3550308",
        } });
      case "/geo/cep/20040002":
        return Response.json({ error: { reason: "cep_provider_unavailable" } }, { status: 503 });
      default:
        throw new Error(`Consulta de CEP inesperada: ${pathname}`);
    }
  });

  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const submissions: Array<{ cidade: string; uf: string; ibge: string }> = [];
  const field = (name: string) => {
    const input = elements(container, (element) => element.getAttribute("id") === `address-${name}`)[0];
    assert.ok(input, `Campo ${name} existe`);
    return propsOf(input);
  };
  const geography = () => [field("cidade").value, field("uf").value, field("ibge").value];
  const change = async (name: string, value: string) => {
    const onChange = field(name).onChange as (event: { target: { value: string } }) => void;
    await act(async () => onChange({ target: { value } }));
  };

  try {
    await act(async () => root.render(<CepAddressFields context={{}} onChange={(address) => {
      const { cidade, uf, ibge } = address;
      submissions.push({ cidade, uf, ibge });
    }} />));
    await change("cep", "01001-000");
    assert.deepEqual(geography(), ["São Paulo", "SP", "3550308"]);
    assert.deepEqual(submissions.at(-1), { cidade: "São Paulo", uf: "SP", ibge: "3550308" });

    await change("cep", "20040-002");
    assert.match(text(container), /Consulta de CEP indisponível; digite o endereço à mão/);
    assert.deepEqual(geography(), ["São Paulo", "SP", "3550308"]);
    await change("cidade", "Rio de Janeiro");
    await change("uf", "rj");
    await change("ibge", "3304557");
    assert.deepEqual(geography(), ["Rio de Janeiro", "RJ", "3304557"]);
    assert.deepEqual(submissions.at(-1), { cidade: "Rio de Janeiro", uf: "RJ", ibge: "3304557" });
  } finally {
    await act(async () => root.unmount());
    container.parentNode?.removeChild(container);
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});
