// B-AUTORIZACAO-INTERNA-DESFAZER (T-10) — o cartão desfaz a autorização dada por dentro, pede o motivo, volta a pedir o documento e
// explica cada recusa; o cartão de revogar fica só para o ato da autoridade; e a linha do tempo conta a história em português.
// Painel REAL, com as permissões do perfil lidas do catálogo do servidor; só o fetch é dublê, com estado.
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { ProcessTimeline } = await import("../src/modules/patios/processes/components/ProcessTimeline");
const { adaptEventsResponse } = await import("../src/modules/patios/processes/processes.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const PID = "550e8400-e29b-41d4-a716-446655440000";
const BASE = `/impound-processes/${PID}/release`;
const APPROVED_AT = "2026-12-22T12:00:00.123Z";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const TECHNICAL = /\b(tenant|approval|undo|oficio|release|undefined|null)\b/;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });
const AUTHORIZED = {
  id: "rel-1", processId: PID, kind: "STANDARD", kindLabel: "Restituição definitiva", status: "AUTHORIZED", statusLabel: "Autorizada", authorityApprovedAt: APPROVED_AT,
  authorityApprovedBy: "user-aprovador", authorityReference: "OF-SIGILOSO", recipientName: "Pessoa Um", recipientPartyId: null, recipientRelationship: "OWNER", transportMode: null, carrierPlate: null,
  recipientPhone: "(81) 90000-0000", recipientStreet: "Rua Exemplo", releasedAt: null, repairDeadline: null, settledTotal: null,
  createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z", approvedWithoutDocument: false, approvedBySamePerson: false,
};
const PROCESS = {
  id: PID, vehiclePlate: "FIC1A23", vehicleUnidentified: false, yardId: "yard-1", profileId: "profile-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento",
  enteredAt: "2026-12-19T10:00:00.000Z", frozenAt: null, originAuthority: "Órgão de Exemplo", custodySeqHead: 1, createdAt: "2026-12-19T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};

function serve(approvalUndo: { allowed: boolean } | null, release: Record<string, unknown> = {}) {
  const server = {
    release: { ...AUTHORIZED, ...release } as Record<string, unknown>,
    approvalUndo,
    undos: [] as Record<string, unknown>[],
    refusal: null as [number, string] | null,
    offline: false,
    /** O que o servidor passa a responder na leitura seguinte à recusa. */
    onRefuse: () => {},
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
    if (path === BASE) {
      const approval = { documentType: "oficio", documents: [], checkedLegacy: false, samePersonReason: null };
      return json(200, { data: server.release, checks: [], approval, approvalUndo: server.approvalUndo });
    }
    if (path === `${BASE}/approve/undo`) {
      server.undos.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (server.offline) throw new TypeError("fetch failed");
      if (server.refusal) {
        server.onRefuse();
        return refuse(...server.refusal);
      }
      server.release = { ...server.release, status: "IN_PROGRESS", authorityApprovedAt: null };
      server.approvalUndo = null;
      return json(200, { data: server.release, checks: [], approval: null, approvalUndo: null });
    }
    return refuse(404, "not_found");
  }) as typeof fetch;
  return server;
}

async function mount(profile: string, processStatus = "RELEASE_IN_PROGRESS") {
  const permissions = [...(ROLE_PERMISSIONS as Record<string, readonly string[]>)[profile]!];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: [profile as never], permissions: permissions as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", role: profile, permissions, enabledModules: [], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const panel = h(LiberacaoPanel, { process: { ...PROCESS, status: processStatus } as never, statement: null, context: {}, onDone: () => undefined });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  const card = () => elements(container, (el) => el.getAttribute("data-liberacao-secao") === "autoridade")[0]!;
  const button = (label: string) => elements(card(), (el) => el.localName === "button" && text(el).trim() === label)[0];
  const click = async (label: string) => {
    const el = button(label);
    assert.ok(el, `botão "${label}" no cartão`);
    await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
    await settle();
  };
  const field = () => elements(card(), (el) => el.getAttribute("id") === "release-undo-reason")[0];
  return {
    text: () => text(card()),
    title: () => text(elements(card(), (el) => el.localName === "h2")[0]!),
    button,
    click,
    field,
    dialog: () => elements(card(), (el) => el.getAttribute("role") === "dialog")[0],
    revert: () => elements(card(), (el) => el.getAttribute("aria-label") === "Revogar autorização da autoridade")[0],
    write: async (value: string) => {
      const el = field();
      assert.ok(el, "campo do motivo");
      await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }));
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
const OPEN = "Desfazer autorização";
const CONFIRM = "Confirmar e desfazer";
const disabled = (el: MiniDomElement | undefined) => {
  assert.ok(el, "botão esperado");
  return Boolean(propsOf(el).disabled);
};

for (const profile of ["legacy_yard_supervisor", "legacy_unit_manager", "manager", "tenant_admin"]) {
  for (const [kind, processStatus] of [["STANDARD", "RELEASE_IN_PROGRESS"], ["FOR_REPAIR", "ACTIVE_CUSTODY"]] as const) {
    test(`o cartao desfaz e a linha do tempo conta (${profile}, ${kind})`, async () => {
      const server = serve({ allowed: true }, { kind });
      const view = await mount(profile, processStatus);
      assert.equal(view.title(), "Autorização da saída", "o ato é da equipe, não da autoridade");
      assert.match(view.text(), /Autorizada em 22\/12\/2026/);
      assert.doesNotMatch(view.text(), /pela autoridade solicitante|user-aprovador|OF-SIGILOSO/, "nem quem aprovou nem o número");
      assert.equal(view.revert(), undefined, "o cartão do portal só daria erro aqui");
      assert.equal(view.dialog(), undefined);

      await view.click(OPEN);
      assert.ok(view.dialog());
      assert.match(view.text(), /Quem retira, transporte e pagamento ficam como estão\./);
      assert.doesNotMatch(view.text(), TECHNICAL);
      assert.doesNotMatch(view.text(), /OF-SIGILOSO/);
      for (const value of ["", "   ", "ab", "...", "123"]) {
        await view.write(value);
        assert.equal(disabled(view.button(CONFIRM)), true, `motivo "${value}"`);
      }
      await view.write("  Documento de outro veículo ");
      assert.equal(disabled(view.button(CONFIRM)), false);
      await view.click(CONFIRM);
      assert.equal(server.undos.length, 1);
      const { client_action_id: id, ...sent } = server.undos[0]!;
      assert.deepEqual(sent, { reason: "Documento de outro veículo", approved_at: APPROVED_AT });
      assert.match(String(id), UUID);
      assert.equal(view.dialog(), undefined, "a janela fecha");
      assert.match(view.text(), /Falta anexar o ofício de liberação/, "o cartão volta a pedir o documento");
      assert.equal(view.button(OPEN), undefined);
      assert.equal(view.title(), "Autorização da saída", "sem autorização, o título é neutro");
      await view.unmount();
    });
  }
}

test("o cartao desfaz e a linha do tempo conta (quem nao pode, e o portal)", async () => {
  serve({ allowed: false });
  const other = await mount("manager");
  assert.match(other.text(), /Autorização registrada/);
  assert.equal(other.button(OPEN), undefined);
  await other.unmount();

  // Com as duas chaves de revogar: o cartão do portal aparece só no ato do portal.
  serve({ allowed: false });
  const internal = await mount("legacy_yard_supervisor");
  assert.equal(internal.revert(), undefined);
  await internal.unmount();
  serve(null);
  const portal = await mount("legacy_yard_supervisor");
  assert.equal(portal.title(), "Autorização da autoridade");
  assert.match(portal.text(), /Autorizada pela autoridade solicitante em 22\/12\/2026/);
  assert.doesNotMatch(portal.text(), /user-aprovador|OF-SIGILOSO/);
  assert.ok(portal.revert());
  assert.equal(portal.button(OPEN), undefined);
  await portal.unmount();
});

test("o cartao desfaz e a linha do tempo conta (recusas)", async () => {
  const cases: readonly (readonly [number, string, RegExp])[] = [
    [400, "undo_reason_invalid", /pelo menos 3 letras/],
    [403, "release_undo_not_allowed", /Só quem autorizou/],
    [404, "process_not_found", /não encontrado/],
    [409, "vehicle_already_left", /já saiu do pátio/],
    [409, "release_approved_in_portal", /dada pela autoridade, no portal/],
    [409, "release_approval_changed", /autorizado de novo enquanto esta tela estava aberta/],
    [409, "release_authority_missing", /já foi desfeita/],
    [409, "release_not_active", /não está mais em andamento/],
    [409, "undo_client_action_payload_mismatch", /já foi registrado com outro motivo/],
  ];
  for (const [status, code, message] of cases) {
    const server = serve({ allowed: true });
    server.refusal = [status, code];
    const view = await mount("legacy_yard_supervisor");
    await view.click(OPEN);
    await view.write("Documento errado");
    await view.click(CONFIRM);
    assert.match(view.text(), message, code);
    assert.doesNotMatch(view.text(), TECHNICAL, code);
    assert.equal(propsOf(view.field()!).value, "Documento errado", "o que a pessoa escreveu fica");
    // Só o motivo recusado e a autorização trocada têm conserto nesta tela; nas outras resta voltar.
    const retry = code === "undo_reason_invalid" || code === "release_approval_changed";
    assert.equal(disabled(view.button(CONFIRM)), !retry, `${code}: confirmar`);
    assert.equal(disabled(view.button("Voltar")), false, code);
    await view.click("Voltar");
    await view.click(OPEN);
    assert.doesNotMatch(view.text(), message, "janela nova não repete a recusa antiga");
    await view.unmount();
  }

  // Outra pessoa já desfez: a janela some com a autorização, e o porquê fica no cartão.
  const gone = serve({ allowed: true });
  gone.refusal = [409, "release_authority_missing"];
  gone.onRefuse = () => {
    gone.release = { ...gone.release, status: "IN_PROGRESS", authorityApprovedAt: null };
    gone.approvalUndo = null;
  };
  const late = await mount("legacy_yard_supervisor");
  await late.click(OPEN);
  await late.write("Documento errado");
  await late.click(CONFIRM);
  assert.equal(late.dialog(), undefined);
  assert.match(late.text(), /A autorização não foi desfeita.*já foi desfeita/);
  await late.unmount();

  // Aba velha: autorizaram de novo. A janela da autorização antiga fecha, para ninguém confirmar o motivo na nova.
  const changed = serve({ allowed: true });
  changed.refusal = [409, "release_approval_changed"];
  changed.onRefuse = () => void (changed.release = { ...changed.release, authorityApprovedAt: "2026-12-22T15:00:00.456Z" });
  const old = await mount("legacy_yard_supervisor");
  await old.click(OPEN);
  await old.write("Documento errado");
  await old.click(CONFIRM);
  assert.equal(old.dialog(), undefined);
  assert.match(old.text(), /autorizado de novo/);
  changed.refusal = null;
  await old.click(OPEN);
  assert.equal(propsOf(old.field()!).value, "", "motivo novo para a autorização nova");
  await old.write("Também está errada");
  await old.click(CONFIRM);
  assert.deepEqual(changed.undos.map((undo) => undo.approved_at), [APPROVED_AT, "2026-12-22T15:00:00.456Z"]);
  assert.notEqual(changed.undos[0]!.client_action_id, changed.undos[1]!.client_action_id);
  await old.unmount();
});

test("o cartao desfaz e a linha do tempo conta (sem resposta, reenvia o mesmo pedido)", async () => {
  const server = serve({ allowed: true });
  server.offline = true;
  const view = await mount("legacy_yard_supervisor");
  await view.click(OPEN);
  await view.write("Documento errado");
  await view.click(CONFIRM);
  assert.ok(view.dialog(), "a janela continua aberta");
  assert.equal(disabled(view.button(CONFIRM)), false, "sem resposta, dá para tentar de novo");
  server.offline = false;
  await view.click(CONFIRM);
  assert.equal(server.undos.length, 2);
  assert.deepEqual(server.undos[0], server.undos[1], "o servidor reconhece o reenvio pelo mesmo id");
  await view.unmount();
});

test("o cartao desfaz e a linha do tempo conta (linha do tempo)", () => {
  const event = (approvalUndo: Record<string, unknown> | undefined) => ({
    id: "ev-1", seq: 7, type: "RELEASE_APPROVAL_UNDONE", typeLabel: "Autorização da saída desfeita", occurredAt: "2026-12-22T13:00:00.000Z",
    payload: { releaseId: PID, undoId: PID }, actorId: PID, prevHash: "a".repeat(64), hash: "b".repeat(64), createdAt: "2026-12-22T13:00:00.000Z", approvalUndo,
  });
  const full = {
    approvedByName: "Supervisor Um", approvedAt: APPROVED_AT, authorityReference: "OF-9", documentType: "oficio", documentUploadedAt: "2026-12-22T11:00:00.000Z",
    undoneByName: "Gestora Dois", undoneAt: "2026-12-22T13:00:00.000Z", reason: "Documento de outro veículo", samePersonReason: "Só eu no plantão",
  };
  const show = (undo: Record<string, unknown> | undefined) => {
    const items = adaptEventsResponse({ items: [event(undo)] });
    assert.equal(items[0]!.type, "RELEASE_APPROVAL_UNDONE");
    return renderToStaticMarkup(h(ProcessTimeline, { events: items })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  };
  const told = show(full);
  for (const piece of ["Autorização da saída desfeita", "Desfeita por: Gestora Dois", "Motivo: Documento de outro veículo", "Tinha sido autorizada por: Supervisor Um",
    "Número do documento: OF-9", "Documento: Ofício de liberação, anexado em", "Motivo de ter autorizado sem outra pessoa: Só eu no plantão"]) {
    assert.ok(told.includes(piece), `${piece} — ${told}`);
  }
  assert.doesNotMatch(told, TECHNICAL);
  assert.doesNotMatch(told, UUID);

  const reader = show({ ...full, reason: null, samePersonReason: null });
  assert.doesNotMatch(reader, /Motivo/, "motivo que não veio não vira linha vazia");
  assert.match(reader, /Desfeita por: Gestora Dois/);
  const old = show({ ...full, approvedByName: null, documentType: null, documentUploadedAt: null, authorityReference: null, samePersonReason: null });
  assert.match(old, /Tinha sido autorizada por: Não informado/);
  assert.match(old, /Documento: Sem documento guardado/);
  assert.doesNotMatch(show(undefined), UUID, "sem o detalhe, a linha não mostra identificador");
});
