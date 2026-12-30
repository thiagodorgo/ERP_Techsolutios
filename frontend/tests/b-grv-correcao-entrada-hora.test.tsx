import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-DESCONTO-PARCIAL, fatia F1 — a correção da entrada mostra a data E a hora gravadas, no dia certo, e trocar só o dia
// mantém a hora. O diálogo real roda no mini-DOM do repositório, com o `fetch` como único dublê.
// O campo usa o fuso do computador: aqui ele é FIXO em São Paulo, para dar o mesmo resultado em qualquer máquina.
process.env.TZ = "America/Sao_Paulo";
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditarProcessoModal } = await import("../src/modules/patios/processes/components/EditarProcessoModal");
type ProcessDetail = import("../src/modules/patios/processes/processes.types").ProcessDetail;

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const PROCESS = {
  id: "550e8400-e29b-41d4-a716-446655440000",
  vehiclePlate: "ABC1D23",
  vehicleBrand: "Marca exemplo",
  vehicleModel: "Modelo exemplo",
  vehicleColor: "Azul",
  removalDocumentNumber: "REM-0042",
  vehicleUnidentified: false,
  status: "RELEASE_IN_PROGRESS",
  statusLabel: "Liberação em andamento",
  // 14/12 22:00 em São Paulo já é dia 15 no horário universal.
  enteredAt: "2026-12-15T01:00:00.000Z",
} as unknown as ProcessDetail;

type Reply = { readonly status: number; readonly body: unknown };

async function openDialog(reply: Reply = { status: 200, body: { data: PROCESS } }, process: ProcessDetail = PROCESS, permissions: string[] = ["impound:correct_entry_date"]) {
  const sent: Array<Record<string, unknown>> = [];
  let saved = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const isPatch = init?.method === "PATCH";
    if (isPatch) sent.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
    const answer = isPatch ? reply : { status: 200, body: { data: [] } };
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const container = dom.doc.createElement("div") as MiniDomElement;
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const context = { permissions };
  await act(async () => root.render(React.createElement(EditarProcessoModal, { process, context, onClose: () => undefined, onSaved: () => { saved += 1; } })));
  await settle();
  const field = (label: string): MiniDomElement => {
    const wrapper = elements(container, (el) => el.localName === "label" && text(el).includes(label))[0];
    assert.ok(wrapper, `o campo "${label}" está na tela`);
    return elements(wrapper, (el) => el.localName === "input")[0]!;
  };
  return {
    sent,
    savedCount: () => saved,
    screen: () => text(container),
    disabled: (label: string) => propsOf(field(label)).disabled,
    entry: () => propsOf(field("Entrada no pátio")) as { type: string; value: string },
    type: async (label: string, value: string) => {
      const { onChange } = propsOf(field(label)) as { onChange: (event: unknown) => void };
      await act(async () => onChange({ target: { value } }));
    },
    save: async () => {
      const form = elements(container, (el) => el.localName === "form")[0]!;
      const { onSubmit } = propsOf(form) as { onSubmit: (event: unknown) => void };
      await act(async () => onSubmit({ preventDefault: () => undefined }));
      await settle();
    },
    close: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("tela: a correcao mantem a hora e mostra o dia certo", async (t) => {
  await t.test("22:00 de 14/12 aparece como 14/12 22:00", async () => {
    const dialog = await openDialog();
    assert.deepEqual([dialog.entry().value, dialog.entry().type], ["2026-12-14T22:00", "datetime-local"]);
    await dialog.close();
  });

  await t.test("trocar só o dia envia o dia novo com a mesma hora", async () => {
    const dialog = await openDialog();
    // O que o campo entrega quando a pessoa troca 14 por 12: a hora que já estava nele continua.
    await dialog.type("Entrada no pátio", dialog.entry().value.replace("2026-12-14", "2026-12-12"));
    await dialog.type("Motivo da correção", "Documento conferido");
    await dialog.save();
    assert.equal(dialog.sent.length, 1);
    assert.equal(dialog.sent[0]!.entered_at, "2026-12-13T01:00:00.000Z", "12/12 22:00 em São Paulo");
    assert.equal(dialog.sent[0]!.entry_date_reason, "Documento conferido");
    assert.equal(dialog.savedCount(), 1);
    await dialog.close();
  });

  for (const [label, prepare] of [
    ["sem mudar a entrada, o campo não vai", async (dialog: Awaited<ReturnType<typeof openDialog>>) => dialog.type("Cor", "Preto")],
    ["mudar e voltar ao valor gravado não envia", async (dialog: Awaited<ReturnType<typeof openDialog>>) => {
      await dialog.type("Entrada no pátio", "2026-12-12T22:00");
      await dialog.type("Entrada no pátio", "2026-12-14T22:00");
    }],
    ["campo vazio não envia", async (dialog: Awaited<ReturnType<typeof openDialog>>) => dialog.type("Entrada no pátio", "")],
  ] as const) {
    await t.test(label, async () => {
      const dialog = await openDialog();
      await prepare(dialog);
      await dialog.save();
      assert.equal(dialog.sent.length, 1);
      assert.equal("entered_at" in dialog.sent[0]!, false);
      assert.equal("entry_date_reason" in dialog.sent[0]!, false);
      await dialog.close();
    });
  }

  await t.test("processo ainda sem entrada: campo vazio", async () => {
    const dialog = await openDialog(undefined, { ...PROCESS, enteredAt: null } as ProcessDetail);
    assert.equal(dialog.entry().value, "");
    await dialog.close();
  });
});

test("tela: a recusa por falta de tarifa aparece em portugues", async () => {
  const dialog = await openDialog({
    status: 422,
    body: { error: { code: "CHARGE_INVALID", reason: "entry_correction_daily_unpostable", message: "x" } },
  });
  await dialog.type("Entrada no pátio", "2026-12-12T00:00");
  await dialog.type("Motivo da correção", "Documento conferido");
  await dialog.save();
  assert.match(dialog.screen(), /A correção não foi salva: falta diária a lançar e não há tarifa vigente na nova data de entrada/);
  assert.doesNotMatch(dialog.screen(), /entry_correction|CHARGE_INVALID/);
  assert.equal(dialog.savedCount(), 0);
  assert.equal(dialog.entry().value, "2026-12-12T00:00", "o que a pessoa digitou continua na tela");
  await dialog.close();
});

test("data e motivo exigem permissão própria, com a ajuda visível", async () => {
  for (const allowed of [false, true]) {
    const dialog = await openDialog(undefined, PROCESS, allowed ? ["impound:correct_entry_date"] : ["impound:update"]);
    try {
      assert.equal(Boolean(dialog.disabled("Entrada no pátio")), !allowed);
      assert.equal(Boolean(dialog.disabled("Motivo da correção")), !allowed);
      assert.match(dialog.screen(), /exige uma permissão específica/);
    } finally {
      await dialog.close();
    }
  }
});
