import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-CORRECAO-DEPOIS-DA-SAIDA — a janela avisa, antes de salvar, que a nova data não mexe na cobrança; o cartão do dossiê mostra
// a data usada na cobrança. Janela real no mini-DOM do repositório, com o `fetch` como único dublê; fuso fixo em São Paulo.
process.env.TZ = "America/Sao_Paulo";
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { EditarProcessoModal } = await import("../src/modules/patios/processes/components/EditarProcessoModal");
const { ProcessIdentityCard } = await import("../src/modules/patios/processes/components/ProcessIdentityCard");
const { adaptProcessDetailResponse } = await import("../src/modules/patios/processes/processes.adapter");
const { ComprovanteLeilao } = await import("../src/modules/patios/settlement/components/ComprovanteLeilao");
type ProcessDetail = import("../src/modules/patios/processes/processes.types").ProcessDetail;

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const DTO = {
  id: "550e8400-e29b-41d4-a716-446655440000", vehiclePlate: "ABC1D23", vehicleBrand: "Marca", vehicleModel: "Modelo", vehicleColor: "Azul",
  vehicleUnidentified: false, status: "RELEASED", statusLabel: "Liberado", driverName: "Motorista", originAuthority: "Autoridade",
  createdAt: "2026-06-14T18:00:00.000Z", enteredAt: "2026-06-14T18:00:00.000Z",
  owner: { name: "Proprietário", address: { street: "Rua Um", number: "10", city: "São Paulo" } },
};
const processOf = (patch: object = {}): ProcessDetail => adaptProcessDetailResponse({ data: { ...DTO, ...patch } })!;

async function openDialog(process: ProcessDetail) {
  const sent: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ data: init?.method === "PATCH" ? DTO : [] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const container = dom.doc.createElement("div") as MiniDomElement;
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const context = {};
  const render = (current: ProcessDetail) => act(async () => root.render(
    React.createElement(EditarProcessoModal, { process: current, context, onClose: () => undefined, onSaved: () => undefined })));
  await render(process);
  await settle();
  return {
    sent, render, screen: () => text(container),
    type: async (label: string, value: string) => {
      const wrapper = elements(container, (el) => el.localName === "label" && text(el).startsWith(label))[0]!;
      const { onChange } = propsOf(elements(wrapper, (el) => el.localName === "input")[0]!) as { onChange: (event: unknown) => void };
      await act(async () => onChange({ target: { value } }));
    },
    save: async () => {
      const { onSubmit } = propsOf(elements(container, (el) => el.localName === "form")[0]!) as { onSubmit: (event: unknown) => void };
      await act(async () => onSubmit({ preventDefault: () => undefined }));
      await settle();
    },
    close: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const RULE = "A nova data fica só no registro: nada é cobrado nem devolvido.";
const LEFT = `Este veículo já saiu do pátio. ${RULE}`;

test("a janela avisa e o dossie mostra a data usada na cobranca", async (t) => {
  for (const [status, message] of [
    ["RELEASED", LEFT], ["TRANSFERRED_OUT", LEFT], ["RELEASED_BY_COURT", LEFT], ["CLOSED", LEFT],
    ["AUCTION_CLOSED", `Este veículo já foi vendido em leilão. ${RULE}`], ["CANCELLED", `Este processo foi anulado. ${RULE}`],
  ] as const) {
    await t.test(`aviso em ${status}`, async () => {
      const dialog = await openDialog(processOf({ status }));
      assert.ok(dialog.screen().includes(message), dialog.screen());
      await dialog.close();
    });
  }

  for (const status of ["RECEPTION", "ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "DIRECT_RECYCLING", "JUDICIAL_HOLD"]) {
    await t.test(`veículo no pátio (${status}) não vê aviso nem a linha`, async () => {
      const process = processOf({ status, entryRecordOnly: false, billingEnteredAt: DTO.enteredAt });
      const dialog = await openDialog(process);
      assert.equal(dialog.screen().includes("nada é cobrado nem devolvido"), false);
      await dialog.close();
      assert.equal(card(process).includes("Entrada usada na cobrança"), false);
    });
  }

  await t.test("o cartão mostra a data da cobrança, ou que ela não existe", () => {
    const corrected = card(processOf({ enteredAt: "2026-06-12T18:00:00.000Z", entryRecordOnly: true, billingEnteredAt: DTO.enteredAt }));
    assert.match(corrected, /Entrada no pátio<\/span><span[^>]*>12\/06\/2026/);
    assert.match(corrected, /Entrada usada na cobrança<\/span><span[^>]*>14\/06\/2026[^<]*15:00[^<]* — a correção não mudou a cobrança</);
    assert.match(card(processOf({ entryRecordOnly: true, billingEnteredAt: null })), /Sem data — a correção não mudou a cobrança/);
  });
});

function card(process: ProcessDetail): string {
  return renderToStaticMarkup(React.createElement(ProcessIdentityCard, { process, yardName: "Pátio", currentSpot: null }));
}

test("a janela envia so o que a pessoa mudou em relacao ao que abriu", async () => {
  const dialog = await openDialog(processOf());
  await dialog.type("Motorista", "Outro motorista");
  await dialog.type("Entrada no pátio", "2026-06-12T15:00");
  await dialog.type("Motivo da correção da data", "Documento conferido");
  // O dossiê releu o processo com a janela aberta e outra pessoa já tinha trocado a cor: a troca dela não é desfeita.
  await dialog.render(processOf({ vehicleColor: "Preto" }));
  await dialog.save();
  assert.deepEqual(dialog.sent, [{ driver_name: "Outro motorista", entered_at: "2026-06-12T18:00:00.000Z", entry_date_reason: "Documento conferido" }]);
  await dialog.close();
});

test("o comprovante do leilao avisa da entrada corrigida, em linha curta", () => {
  const settlement = { status: "DISTRIBUTED", statusLabel: "Distribuída", soldRound: 1, hammerAmount: "5000.00", ownerBalanceAmount: "4360.00", currency: "BRL" };
  const receipt = (process: ProcessDetail) => renderToStaticMarkup(React.createElement(ComprovanteLeilao as never, { settlement, allocations: [], process, certame: null, onClose: () => undefined } as never));
  assert.match(receipt(processOf({ enteredAt: "2026-06-12T18:00:00.000Z", entryRecordOnly: true, billingEnteredAt: DTO.enteredAt })), /Data corrigida depois do leilão encerrado; os valores não mudaram\./);
  assert.equal(receipt(processOf({ entryRecordOnly: false, billingEnteredAt: DTO.enteredAt })).includes("Data corrigida"), false);
});
