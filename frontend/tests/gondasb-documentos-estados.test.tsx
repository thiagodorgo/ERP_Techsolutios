import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { elements, installMiniDom, propsOf, serialize } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const context = { tenantId: "organizacao-exemplo", branchId: "patio-exemplo", token: "sessao-ficticia" };

for (const [status, tone] of [[403, "forbidden"], [500, "error"]] as const) {
  test(`documentos: leitura ${status} usa o estado ${tone} e mantém a impressão fechada`, async () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      return new Response(JSON.stringify({ error: { code: status === 403 ? "forbidden" : "unavailable" } }),
        { status, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const { createRoot } = await import("react-dom/client");
    const { NotificacaoProprietarioPrint } = await import("../src/modules/patios/notifications/components/NotificacaoProprietarioDocument");
    const container = dom.doc.createElement("div");
    dom.doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const settle = async () => { await act(async () => { for (let i = 0; i < 24; i += 1) await Promise.resolve(); }); };
    try {
      await act(async () => root.render(<NotificacaoProprietarioPrint context={context} processId="processo-exemplo" onClose={() => undefined} />));
      await settle();
      assert.ok(requests > 0, "a leitura passou pelo serviço real com a borda HTTP dublada");
      assert.match(serialize(container), status === 403 ? /perfil não pode ver os dados/ : /dados do veículo/);
      assert.equal(elements(container, (el) => el.getAttribute("data-state") === tone).length, 1, serialize(container));
      const print = elements(container, (el) => el.getAttribute("aria-label") === "Imprimir notificação")[0];
      assert.ok(print);
      assert.equal(propsOf(print).disabled, true, "nenhuma folha parcial é liberada");
      if (status === 500) {
        const retry = elements(container, (el) => el.localName === "button" && serialize(el).includes("Tentar de novo"))[0];
        assert.ok(retry, "a recuperação continua disponível");
        const before = requests;
        await act(async () => retry.click());
        await settle();
        assert.ok(requests > before, "o botão consulta o serviço novamente");
      }
    } finally {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    }
  });
}
