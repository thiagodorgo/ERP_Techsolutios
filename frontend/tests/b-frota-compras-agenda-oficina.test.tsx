import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, serialize, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-FROTA-COMPRAS fatia (d) — modal de agendamento da oficina e estado REAL de veículo parado.
// Transporte simulado (fetch dublado) com o DTO REAL de maintenance-order.dto.ts e o contrato de resposta
// de API_CONTRACTS.md:3212–3214: agendar (PATCH do formulário existente), confirmar, passar para em
// serviço e concluir (POST workshop), conflito 409 sem selo falso e com recarga antes do retry, e
// ocultação sem as chaves da rota e para a autoria impeditiva (createdBy do detalhe).

process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { WorkshopScheduleModal } = await import("../src/modules/fleet/maintenance/components/WorkshopScheduleModal");
const { updateMaintenanceOrder } = await import("../src/modules/fleet/maintenance/maintenance-orders.service");
const { formatMaintenanceDate } = await import("../src/modules/fleet/maintenance/maintenance-orders.adapter");
import type { MaintenanceOrder } from "../src/modules/fleet/maintenance/maintenance-orders.types";

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const h = React.createElement;

// ─────────────────────────── Servidor falso (contrato real) ───────────────────────────
const CURRENT_USER = "user-gestor-1";
const OTHER_USER = "user-outro-9";
let actingUserId = CURRENT_USER;

type ServerOrder = {
  workshopStatus: string;
  vehicleStoppedAt: string | null;
  vehicleRestoredAt: string | null;
  supplierId: string | null;
  supplier: string | null;
  scheduledFor: string | null;
  createdBy: string | null;
  status: string;
  isActive: boolean;
};

let server: ServerOrder;
let conflictNext = false;
let failReads = false;
const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];

function resetServer(partial: Partial<ServerOrder> = {}) {
  server = {
    workshopStatus: "scheduled",
    vehicleStoppedAt: null,
    vehicleRestoredAt: null,
    supplierId: "sup-oficina-1",
    supplier: "Oficina do Pátio",
    scheduledFor: "2026-12-30T12:00:00.000Z",
    createdBy: OTHER_USER,
    status: "agendada",
    isActive: true,
    ...partial,
  };
  conflictNext = false;
  failReads = false;
  actingUserId = CURRENT_USER;
  calls.length = 0;
}

// Espelho do mapa de transições do serviço (maintenance-order.service.ts:271–274).
const FLOW: Record<string, string[]> = {
  scheduled: ["confirmed", "canceled"],
  confirmed: ["in_service", "canceled"],
  in_service: ["done", "canceled"],
  done: [],
  canceled: [],
};

// DTO REAL: mesmos campos de toMaintenanceOrderDto (detalhe, com totals/items/createdBy).
function detailDto() {
  return {
    data: {
      id: "mo-1",
      vehicleId: "veh-1",
      workshopStatus: server.workshopStatus,
      vehicleStoppedAt: server.vehicleStoppedAt,
      vehicleRestoredAt: server.vehicleRestoredAt,
      type: "preventiva",
      status: server.status,
      scheduledFor: server.scheduledFor,
      completedAt: null,
      cost: null,
      supplier: server.supplier,
      supplierId: server.supplierId,
      odometer: null,
      nextDueAt: null,
      nextDueOdometer: null,
      description: "Revisão de fim de ano",
      isActive: server.isActive,
      totals: { totalServices: 0, totalProducts: 0, total: 0, itemCount: 0 },
      items: [],
      createdBy: server.createdBy,
      updatedBy: null,
      createdAt: "2026-12-27T10:00:00.000Z",
      updatedAt: "2026-12-27T10:00:00.000Z",
    },
  };
}

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
  calls.push({ method, url, body });

  if (method === "POST" && /\/maintenance-orders\/mo-1\/workshop$/.test(url)) {
    if (conflictNext) {
      conflictNext = false;
      return json({ error: { code: "MAINTENANCE_CONFLICT", reason: "workshop_changed", message: "Workshop appointment changed; retry." } }, 409);
    }
    const desired = body?.status;
    if (typeof desired !== "string" || !Object.hasOwn(FLOW, desired)) {
      return json({ error: { code: "MAINTENANCE_INVALID", reason: "invalid_workshop_status", message: "Invalid workshop status." } }, 400);
    }
    if (!FLOW[server.workshopStatus].includes(desired)) {
      return json({ error: { code: "MAINTENANCE_INVALID", reason: "invalid_workshop_transition", message: "Invalid workshop transition." } }, 422);
    }
    if (desired === "confirmed") {
      if (server.createdBy === actingUserId) {
        return json({ error: { code: "MAINTENANCE_FORBIDDEN", reason: "self_workshop_confirmation", message: "The creator cannot confirm." } }, 403);
      }
      if (!server.supplierId || !server.scheduledFor) {
        return json({ error: { code: "MAINTENANCE_INVALID", reason: "workshop_details_required", message: "Workshop and time required." } }, 422);
      }
      server.vehicleStoppedAt = "2026-12-28T09:00:00.000Z";
    }
    if ((desired === "done" || desired === "canceled") && server.vehicleStoppedAt) {
      server.vehicleRestoredAt = "2026-12-28T11:00:00.000Z";
    }
    server.workshopStatus = desired;
    return json(detailDto(), 200);
  }

  if (/\/maintenance-orders\/mo-1$/.test(url)) {
    if (method === "GET") return failReads ? json({ error: { code: "X", message: "x" } }, 503) : json(detailDto(), 200);
    if (method === "PATCH") {
      // update() do servidor: confirmed|in_service bloqueiam supplier/isActive (409 workshop_active).
      if ((server.workshopStatus === "confirmed" || server.workshopStatus === "in_service") &&
        (body?.isActive === false || body?.supplierId !== undefined)) {
        return json({ error: { code: "MAINTENANCE_CONFLICT", reason: "workshop_active", message: "Finish the workshop appointment first." } }, 409);
      }
      if (body && "supplierId" in body) server.supplierId = (body.supplierId as string | null) ?? null;
      if (body && "supplier" in body) server.supplier = (body.supplier as string | null) ?? null;
      if (body && "scheduledFor" in body) server.scheduledFor = (body.scheduledFor as string | null) ?? null;
      return json(detailDto(), 200);
    }
  }

  return json({ error: { code: "MAINTENANCE_ORDER_NOT_FOUND", reason: "not_found", message: "Not found." } }, 404);
}) as typeof fetch;

// ─────────────────────────── Renderização (mini-dom + act) ───────────────────────────
const LIST_ROW = {
  id: "mo-1",
  vehicleId: "veh-1",
  workshopStatus: "scheduled",
  vehicleStoppedAt: null,
  vehicleRestoredAt: null,
  createdBy: null, // a lista NÃO traz createdBy — a autoria só vem da leitura de detalhe
  type: "preventiva",
  status: "agendada",
  scheduledFor: null,
  completedAt: null,
  cost: null,
  supplier: null,
  supplierId: null,
  odometer: null,
  nextDueAt: null,
  nextDueOdometer: null,
  description: "Revisão de fim de ano",
  isActive: true,
  itemCount: 0,
  itemsTotal: 0,
  createdAt: "2026-12-27T10:00:00.000Z",
  updatedAt: "2026-12-27T10:00:00.000Z",
} as MaintenanceOrder;

let editScheduleClicks = 0;
let transitionedCount = 0;

async function renderModal(props: Record<string, unknown> = {}) {
  editScheduleClicks = 0;
  transitionedCount = 0;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(WorkshopScheduleModal, {
        order: LIST_ROW,
        context: { token: "tok-teste" },
        currentUserId: CURRENT_USER,
        canUpdate: true,
        canWorkshop: true,
        canScreen: true,
        onClose: () => undefined,
        onEditSchedule: () => { editScheduleClicks += 1; },
        onTransitioned: () => { transitionedCount += 1; },
        ...props,
      }),
    );
  });
  await settle();
  return {
    container,
    root,
    html: () => serialize(container as unknown as MiniDomNode),
    button: (label: string) =>
      elements(container as unknown as MiniDomNode, (el) => el.localName === "button" && text(el).includes(label))[0] as MiniDomElement | undefined,
    async click(label: string) {
      const target = this.button(label);
      assert.ok(target, `botão "${label}" presente`);
      await act(async () => {
        target!.click();
      });
      await settle();
    },
    async close() {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

// ─────────────────────────── Testes ───────────────────────────

test("agendar: o salvar oficina e data é o PATCH do formulário existente e o modal mostra o que foi salvo", async () => {
  resetServer({ supplierId: null, supplier: null, scheduledFor: null });
  const context = { token: "tok-teste" };

  // O gesto de salvar (MaintenanceFormModal → updateMaintenanceOrder) leva oficina + hora no PATCH.
  const saved = await updateMaintenanceOrder(context, "mo-1", {
    supplierId: "sup-oficina-1",
    supplier: "Oficina do Pátio",
    scheduledFor: "2026-12-30T12:00:00.000Z",
  });
  const patch = calls.find((call) => call.method === "PATCH");
  assert.ok(patch, "PATCH enviado");
  assert.equal(patch.body?.supplierId, "sup-oficina-1");
  assert.equal(patch.body?.scheduledFor, "2026-12-30T12:00:00.000Z");
  assert.equal(saved?.supplierId, "sup-oficina-1");

  const modal = await renderModal();
  const html = modal.html();
  assert.match(html, /Oficina do Pátio/);
  assert.match(html, /30\/12\/2026/); // horário salvo, formatado pelo formatMaintenanceDate
  // Sem parada gravada no servidor → sem selo.
  assert.doesNotMatch(html, /Veículo parado/);
  await modal.close();
});

test("confirmar: gesto distinto pela rota workshop; selo 'Veículo parado' só depois do estado devolvido", async () => {
  resetServer(); // agendamento salvo, autoria de outra pessoa
  const modal = await renderModal();

  // Antes do gesto: sem selo (nada de efeito presumido de clique).
  assert.doesNotMatch(modal.html(), /Veículo parado/);
  assert.ok(modal.button("Confirmar agendamento"), "confirmação visível para quem tem alçada e não é o autor");

  await modal.click("Confirmar agendamento");

  const post = calls.find((call) => call.method === "POST" && /\/workshop$/.test(call.url));
  assert.ok(post, "POST workshop enviado");
  assert.deepEqual(post.body, { status: "confirmed" });
  // Recarregou o detalhe DEPOIS do POST (o selo vem do servidor, não da resposta otimista).
  const postIndex = calls.indexOf(post);
  assert.ok(calls.some((call, index) => index > postIndex && call.method === "GET"), "GET de recarga após o POST");
  assert.equal(transitionedCount, 1);
  assert.match(modal.html(), /Veículo parado/);
  assert.match(modal.html(), /Confirmado/);
  await modal.close();
});

test("em serviço e concluir: o fluxo segue o mapa do servidor e a liberação apaga o selo", async () => {
  resetServer({ workshopStatus: "confirmed", vehicleStoppedAt: "2026-12-28T09:00:00.000Z" });
  const modal = await renderModal();
  assert.match(modal.html(), /Veículo parado/);

  await modal.click("Passar para em serviço");
  const inService = calls.find((call) => call.method === "POST" && call.body?.status === "in_service");
  assert.ok(inService, "POST {status:in_service}");
  assert.match(modal.html(), /Veículo parado/); // confirmed|in_service mantém a parada (estado do servidor)

  await modal.click("Concluir serviço");
  const done = calls.find((call) => call.method === "POST" && call.body?.status === "done");
  assert.ok(done, "POST {status:done}");
  assert.doesNotMatch(modal.html(), /Veículo parado/); // servidor restaurou → selo some
  assert.match(modal.html(), /Viatura liberada/);
  await modal.close();
});

test("conflito 409: sem selo falso, estado recarregado antes de repetir e dados salvos preservados", async () => {
  resetServer();
  conflictNext = true;
  const modal = await renderModal();

  await modal.click("Confirmar agendamento");

  const html = modal.html();
  // Sem selo falso: a recusa NÃO marca veículo parado (só o estado do servidor marca).
  assert.doesNotMatch(html, /Veículo parado/);
  assert.equal(server.workshopStatus, "scheduled");
  assert.equal(server.vehicleStoppedAt, null);
  // Mensagem de conflito + recarga do estado antes do retry (GET depois do POST recusado).
  assert.match(html, /Outra pessoa mudou este agendamento/);
  const post = calls.find((call) => call.method === "POST" && /\/workshop$/.test(call.url));
  assert.ok(post);
  const postIndex = calls.indexOf(post);
  assert.ok(calls.some((call, index) => index > postIndex && call.method === "GET"), "recarregou o estado após o conflito");
  // Dados salvos preservados na vista (oficina + horário seguem exibidos) e o gesto pode ser repetido.
  assert.match(html, /Oficina do Pátio/);
  assert.match(html, /30\/12\/2026/);
  assert.ok(modal.button("Confirmar agendamento"), "retry disponível após recarga");
  await modal.close();
});

test("ocultação sem as chaves: sem update+workshop+tela nenhum gesto de transição aparece", async () => {
  for (const override of [
    { canWorkshop: false },
    { canUpdate: false },
    { canScreen: false },
  ]) {
    resetServer();
    const modal = await renderModal(override);
    const html = modal.html();
    assert.doesNotMatch(html, /Confirmar agendamento/, `oculto com ${JSON.stringify(override)}`);
    assert.doesNotMatch(html, /Cancelar agendamento/);
    assert.doesNotMatch(html, /Passar para em serviço/);
    // O estado segue visível (leitura não é transição).
    assert.match(html, /Oficina do Pátio/);
    await modal.close();
  }
});

test("autoria impeditiva: quem criou a ordem não vê a confirmação (createdBy vem do detalhe)", async () => {
  resetServer({ createdBy: CURRENT_USER });
  const modal = await renderModal();
  assert.doesNotMatch(modal.html(), /Confirmar agendamento/);
  await modal.close();

  // Controle positivo: outra autoria, mesmas chaves → confirmação visível.
  resetServer({ createdBy: OTHER_USER });
  const other = await renderModal();
  assert.ok(other.button("Confirmar agendamento"));
  await other.close();
});

test("formatMaintenanceDate devolve data legível para o horário salvo", () => {
  assert.match(formatMaintenanceDate("2026-12-30T12:00:00.000Z"), /30\/12\/2026/);
});

test("conflito 409 com releitura falhando: nenhum gesto repete até reler", async () => {
  resetServer();
  const modal = await renderModal();
  conflictNext = true;
  failReads = true;
  await modal.click("Confirmar agendamento");

  assert.match(modal.html(), /Não foi possível atualizar/);
  assert.equal(modal.button("Confirmar agendamento")!.getAttribute("disabled"), "");
  assert.equal(modal.button("Salvar oficina e data")!.getAttribute("disabled"), "");

  failReads = false;
  await modal.click("Tentar novamente");
  assert.equal(modal.button("Confirmar agendamento")!.getAttribute("disabled"), null);
  await modal.close();
});

test("ida e volta da oficina aparecem com data e hora do servidor", async () => {
  resetServer({ workshopStatus: "done", vehicleStoppedAt: "2026-12-27T11:05:00.000Z", vehicleRestoredAt: "2026-12-28T20:30:00.000Z" });
  const modal = await renderModal();
  assert.match(text(modal.container as unknown as MiniDomNode), /Ida à oficina27\/12\/2026, \d{2}:05/);
  assert.match(text(modal.container as unknown as MiniDomNode), /Volta da oficina28\/12\/2026, \d{2}:30/);
  await modal.close();
});
