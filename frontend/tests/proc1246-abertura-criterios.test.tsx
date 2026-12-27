// Os quatro critérios da abertura (proprietário, placa, modelo e cor) na janela "Novo processo", inclusive no bem não
// identificado, que usa a placa do registro. Janela montada, servidor de mentira e dados sintéticos.
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { NovoProcessoModal } = await import("../src/modules/patios/processes/components/NovoProcessoModal");
const { EMPTY_PROCESS_DRAFT, processDraftKey, readProcessDraft, writeProcessDraft } = await import("../src/modules/patios/processes/processes.draft");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const ORG = "org-sintetica";
const USER = "88888888-8888-4888-8888-888888888881";
const YARD = "22222222-2222-4222-8222-222222222222";
const PROFILE = "11111111-1111-4111-8111-111111111111";
const VEHICLE_TYPE = "55555555-5555-4555-8555-555555555555";

let sent: Record<string, unknown>[] = [];
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (init?.method === "POST") {
    sent.push(JSON.parse(String(init.body)));
    return reply(201, { data: { id: "77777777-7777-4777-8777-777777777777", status: "IN_REMOVAL", warnings: [] } });
  }
  if (url.includes("/entry-options")) return reply(200, { data: { yards: [{ id: YARD, name: "Pátio Sintético" }], profiles: [{ id: PROFILE, name: "Convênio Sintético" }], vehicleTypes: [{ id: VEHICLE_TYPE, name: "Tipo Sintético" }] } });
  if (url.includes("/branch-options")) return reply(200, { data: { sectors: [], uops: [], defaultBranchId: null, defaultUopId: null } });
  return reply(200, { data: { items: [] } });
}) as typeof fetch;

const complete = {
  ...EMPTY_PROCESS_DRAFT, plate: "ABC1D23", ownerName: "Proprietário Sintético", brand: "Fabricante", model: "Modelo", color: "Cor",
  vehicleTypeId: VEHICLE_TYPE, profileId: PROFILE, yardId: YARD, originAuthority: "Autoridade Municipal", removalDocumentNumber: "REM-0001",
  unidentified: true, unidentifiedReason: "Sem placa no veículo",
};

async function mount(draft: Partial<typeof complete>) {
  sent = [];
  writeProcessDraft(processDraftKey(ORG, USER), { ...complete, ...draft });
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(<NovoProcessoModal context={{ tenantId: ORG, permissions: ["impound:create"] }} userId={USER} onClose={() => undefined} onCreated={() => undefined} />));
  await settle();
  return {
    container,
    submit: async () => {
      const form = elements(container, (el) => el.localName === "form")[0]!;
      await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("bem não identificado: a janela pede a placa do registro, mostra na conferência e a envia", async () => {
  const first = await mount({ step: 0 });
  assert.match(text(first.container), /Placa do registro \*/);
  assert.match(text(first.container), /pelo chassi/);
  assert.match(text(first.container), /Nome do proprietário \*/);
  await first.unmount();

  const page = await mount({ step: 2 });
  assert.match(text(page.container), /ABC1D23 · Bem não identificado/);
  await page.submit();
  assert.equal(sent.length, 1);
  assert.deepEqual(
    [sent[0]!.vehicle_unidentified, sent[0]!.unidentified_reason, sent[0]!.vehicle_plate, sent[0]!.owner_name, sent[0]!.vehicle_model, sent[0]!.vehicle_color],
    [true, "Sem placa no veículo", "ABC1D23", "Proprietário Sintético", "Modelo", "Cor"],
  );
  await page.unmount();
});

const CRITERIA = [
  ["ownerName", "Informe o nome do proprietário."],
  ["plate", "Informe a placa do registro."],
  ["model", "Informe o modelo."],
  ["color", "Informe a cor."],
] as const;

for (const [field, message] of CRITERIA) {
  test(`abertura sem ${field} (vazio ou só espaço): não avança e não salva`, async () => {
    for (const value of ["", "   "]) {
      const step = await mount({ step: 0, [field]: value });
      await step.submit();
      assert.ok(text(step.container).includes(message), message);
      assert.equal(readProcessDraft(processDraftKey(ORG, USER))!.step, 0);
      await step.unmount();

      const save = await mount({ step: 2, [field]: value });
      await save.submit();
      assert.equal(sent.length, 0);
      assert.ok(text(save.container).includes(message), message);
      await save.unmount();
    }
  });
}

test("recusa do servidor no nome do proprietário: a janela marca o campo e volta ao passo dele", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST"
      ? reply(422, { error: { code: "IMPOUND_INVALID", reason: "creation_requirement_missing", field: "owner_name", message: "x" } })
      : previous(input, init)) as typeof fetch;
  try {
    const page = await mount({ step: 2 });
    await page.submit();
    assert.ok(text(page.container).includes("Falta o nome do proprietário."), text(page.container));
    const marked = elements(page.container, (el) => el.localName === "input" && el.getAttribute("aria-invalid") === "true");
    assert.equal(marked.length, 1);
    assert.equal(readProcessDraft(processDraftKey(ORG, USER))!.step, 0);
    await page.unmount();
  } finally {
    globalThis.fetch = previous;
  }
});
