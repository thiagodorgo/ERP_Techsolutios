import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { RecepcaoPanel } = await import("../src/modules/patios/processes/components/RecepcaoPanel");
const { adaptProcessDetailResponse } = await import("../src/modules/patios/processes/processes.adapter");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let round = 0; round < 8; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const PROCESS = "00000000-0000-4000-8000-000000000001";
const posted: Array<{ url: string; body: unknown }> = [];
let failure: { status: number; reason: string } | null = null;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith(`/impound-processes/${PROCESS}/reception-pending`)) {
    posted.push({ url, body: JSON.parse(String(init?.body)) });
    if (failure) return json(failure.status, { error: { code: "IMPOUND", reason: failure.reason, message: "x" } });
    return new Response(null, { status: 204 });
  }
  return json(200, { data: null });
}) as typeof fetch;

async function mount(props: { status?: "RECEPTION" | "ACTIVE_CUSTODY"; canTransition?: boolean; canRegisterPending?: boolean }) {
  posted.length = 0;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(RecepcaoPanel, {
        processId: PROCESS,
        context: { tenantId: "org-sintetica" } as never,
        status: props.status ?? "RECEPTION",
        reading: { state: "reading", view: null } as never,
        canInspect: false,
        canTransition: props.canTransition ?? true,
        canReceive: props.canTransition ?? true,
        canRegisterPending: props.canRegisterPending ?? true,
        onOpen: () => undefined,
      }),
    );
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const body = () => dom.doc.body as unknown as MiniDomElement;
const button = (name: RegExp) => elements(body(), (el) => el.localName === "button" && name.test(el.getAttribute("aria-label") ?? text(el).trim()))[0];
const reasonField = () => elements(body(), (el) => el.localName === "textarea")[0]!;
const fire = async (el: MiniDomElement, handler: "onClick" | "onChange", value?: string) => {
  assert.ok(el, `elemento ausente (${handler})`);
  await act(async () => {
    (propsOf(el)[handler] as (event: unknown) => void)({ target: { value }, stopPropagation: () => undefined, preventDefault: () => undefined });
  });
  await settle();
};

test("T-7-2 tela: o motivo é obrigatório e é a única coisa enviada", async () => {
  const view = await mount({});
  await fire(button(/^Registrar pendência$/)!, "onClick");
  assert.equal(propsOf(button(/^Salvar pendência$/)!).disabled, true);
  await fire(reasonField(), "onChange", "   ");
  assert.equal(propsOf(button(/^Salvar pendência$/)!).disabled, true);
  await fire(reasonField(), "onChange", "  Aguardando o responsável  ");
  await fire(button(/^Salvar pendência$/)!, "onClick");
  assert.deepEqual(posted.map((call) => call.body), [{ reason: "Aguardando o responsável" }]);
  assert.match(text(view.container), /Pendência registrada\. O veículo continua aguardando o recebimento\./);
  assert.equal(reasonField(), undefined, "a janela fecha");
  await view.unmount();
});

test("tela: a recusa explica o motivo e mantém o que foi escrito", async () => {
  const view = await mount({});
  await fire(button(/^Registrar pendência$/)!, "onClick");
  await fire(reasonField(), "onChange", "Sem responsável");
  for (const [status, reason, expected] of [
    [409, "reception_deliverer_cannot_receive", /Quem concluiu a entrega não pode registrar/],
    [409, "reception_required", /não está mais em recepção/],
    [403, "permission_required", /Acesso não permitido/],
    [500, "unknown", /O motivo continua aqui; tente de novo/],
  ] as const) {
    failure = { status, reason };
    await fire(button(/^Salvar pendência$/)!, "onClick");
    assert.match(text(body()), expected);
    assert.equal(propsOf(reasonField()).value, "Sem responsável");
    assert.doesNotMatch(text(body()), /Pendência registrada/);
  }
  failure = null;
  await view.unmount();
});

test("tela: a ação só aparece em recepção, com a permissão e quando o servidor diz que pode", async () => {
  for (const props of [{ canTransition: false }, { canRegisterPending: false }, { status: "ACTIVE_CUSTODY" as const }]) {
    const view = await mount(props);
    assert.equal(button(/^Registrar pendência$/), undefined, JSON.stringify(props));
    await view.unmount();
  }
});

test("adaptador: sem a resposta do servidor a ação fica escondida", () => {
  const raw = { id: PROCESS, status: "RECEPTION", vehiclePlate: "ABC1D23" };
  const read = (extra: Record<string, unknown>) => adaptProcessDetailResponse({ data: { ...raw, ...extra } })?.canRegisterReceptionPending;
  assert.equal(read({}), false);
  assert.equal(read({ canRegisterReceptionPending: true }), true);
});
