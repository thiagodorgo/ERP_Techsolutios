import assert from "node:assert/strict";
import test, { after } from "node:test";

import { text } from "./helpers/mini-dom";
import { act, assertSemErroNoConsole, h, montar, servidor, settle, type Reply } from "./helpers/pagina-viva";

// Ensaio geral de 02/01, pátio: a guia de débitos acompanha o lançamento da remoção (D10).
after(assertSemErroNoConsole);

const { useEntryComposition } = await import("../src/modules/patios/charges/useEntryComposition");
const { mockSession } = await import("../src/mocks/auth/context");
const { useStatement } = await import("../src/modules/patios/charges/useStatement");

const PROCESS = "11111111-1111-4111-8111-111111111111";
const SERVICE = "22222222-2222-4222-8222-222222222222";
const CONTEXT = {};

test("D10: lançada a remoção, a guia mostra o valor mesmo com a releitura da composição ainda pendente", async () => {
  let launched = false;
  servidor(({ method, path }): Reply => {
    if (method === "POST" && path.endsWith("/entry-charges")) {
      launched = true;
      return { status: 201, body: { data: { exempt: false, charges: [], idempotentReplay: false } } };
    }
    if (path.endsWith("/entry-charge-options")) return { body: { data: { items: [] } } };
    if (path.endsWith("/entry-charges")) {
      // Rede lenta: a releitura da composição não volta; a da guia volta.
      return launched ? new Promise(() => {}) : { body: { data: { registered: false, exempt: false, exemptionReason: null, itemCount: 0, createdAt: null } } };
    }
    if (path.includes("/charges")) {
      const total = launched ? "200.00" : "0.00";
      return { body: { data: { processId: PROCESS, currency: "BRL", lines: [], subtotals: [], total, paidTotal: "0.00", balance: total, asOf: "2027-01-02T12:00:00.000Z" } } };
    }
    return null;
  });
  let submit: ReturnType<typeof useEntryComposition>["submit"] | undefined;
  function Ficha() {
    const guia = useStatement(PROCESS);
    const entry = useEntryComposition(CONTEXT, PROCESS, guia.reload);
    submit = entry.submit;
    return h("p", null, `Total da guia: ${guia.statement?.total ?? "sem leitura"}`, entry.error?.message ?? "");
  }
  const page = await montar({ page: Ficha, route: "/ficha", organization: mockSession.tenant.id, permissions: ["charging:read", "charging:create", "charging:entry_items", "screen:impound_charges"] });
  assert.match(text(page.main()), /Total da guia: 0\.00/);
  await act(async () => { void submit!({ items: [{ serviceCatalogId: SERVICE, kind: "REMOVAL" }] } as never); });
  await settle();
  assert.match(text(page.main()), /Total da guia: 200\.00/);
});
