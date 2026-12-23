// B-SUPERVISOR-AUTORIZA-SAIDA (T-08) — o cartão da autorização mostra o que falta, anexa com o tipo certo, deixa escolher,
// pede o motivo só a quem conferiu o sistema antigo e explica cada recusa. Painel REAL, com as permissões do perfil lidas
// do catálogo do servidor; só o fetch é dublê, com estado.
import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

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

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const PID = "550e8400-e29b-41d4-a716-446655440000";
const BASE = `/impound-processes/${PID}/release`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });
const RELEASE = {
  id: "rel-1", processId: PID, kind: "STANDARD", status: "IN_PROGRESS", authorityApprovedAt: null, recipientName: "Pessoa Um", recipientPartyId: null,
  recipientRelationship: "OWNER", transportMode: null, carrierPlate: null, recipientPhone: "(81) 90000-0000", recipientStreet: "Rua Exemplo",
  releasedAt: null, repairDeadline: null, settledTotal: null, createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
  approvedWithoutDocument: false, approvedBySamePerson: false,
};
const PROCESS = {
  id: PID, vehiclePlate: "FIC1A23", vehicleUnidentified: false, yardId: "yard-1", profileId: "profile-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento",
  enteredAt: "2026-12-19T10:00:00.000Z", frozenAt: null, originAuthority: "Órgão de Exemplo", custodySeqHead: 1, createdAt: "2026-12-19T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};
const old = { id: "doc-antigo", documentType: "oficio", uploadedAt: "2026-12-19T12:00:00.000Z", uploadedByName: "Quem apreendeu" };
type Approval = { documentType: string; documents: unknown[]; checkedLegacy: boolean; samePersonReason: string | null };

function serve(approval: Partial<Approval> | null = {}, release: Record<string, unknown> = {}) {
  const server = {
    release: { ...RELEASE, ...release } as Record<string, unknown>,
    approval: approval === null ? null : { documentType: "oficio", documents: [] as unknown[], checkedLegacy: false, samePersonReason: null, ...approval },
    uploads: [] as Record<string, unknown>[],
    approvals: [] as Record<string, unknown>[],
    refuseUpload: null as [number, string] | null,
    refuseApproval: null as [number, string] | null,
    reads: 0,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
    if (path === BASE) {
      server.reads += 1;
      return json(200, { data: server.release, checks: [], approval: server.approval });
    }
    if (path === "/attachments" && init?.method === "POST") {
      if (server.refuseUpload) return refuse(...server.refuseUpload);
      const form = init.body as FormData;
      server.uploads.push({ entity_type: form.get("entity_type"), entity_id: form.get("entity_id"), document_type: form.get("document_type") });
      server.approval!.documents = [{ id: "doc-novo", documentType: form.get("document_type"), uploadedAt: "2026-12-22T12:00:00.000Z", uploadedByName: "Eu" }, ...server.approval!.documents];
      return json(201, { data: { id: "doc-novo", entityType: "custody_document", entityId: PID, fileName: "x.pdf", status: "stored", uploadedAt: "2026-12-22T12:00:00.000Z" } });
    }
    if (path === `${BASE}/approve`) {
      if (server.refuseApproval) return refuse(...server.refuseApproval);
      server.approvals.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      server.release = { ...server.release, status: "AUTHORIZED", authorityApprovedAt: "2026-12-22T12:00:00.000Z" };
      return json(200, { data: server.release });
    }
    return refuse(404, "not_found");
  }) as typeof fetch;
  return server;
}

async function mount(profile: string) {
  const permissions = [...(ROLE_PERMISSIONS as Record<string, readonly string[]>)[profile]!];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: [profile as never], permissions: permissions as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", role: profile, permissions, enabledModules: [], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const panel = h(LiberacaoPanel, { process: PROCESS as never, statement: null, context: {}, onDone: () => undefined });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  const all = (match: (el: MiniDomElement) => boolean, from: MiniDomNode = container) => elements(from, match);
  const card = () => all((el) => el.getAttribute("data-liberacao-secao") === "autoridade")[0]!;
  const inCard = (match: (el: MiniDomElement) => boolean) => all(match, card());
  const file = () => inCard((el) => el.localName === "input" && propsOf(el).type === "file")[0];
  const change = async (el: MiniDomElement | undefined, target: Record<string, unknown>) => {
    assert.ok(el, "campo esperado no cartão");
    await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target }));
    await settle();
  };
  return {
    text: () => text(card()),
    radios: () => inCard((el) => el.localName === "input" && propsOf(el).type === "radio"),
    file,
    field: (id: string) => inCard((el) => el.getAttribute("id") === id)[0],
    register: () => inCard((el) => el.getAttribute("aria-label") === "Registrar autorização da autoridade")[0],
    change,
    attach: () => change(file(), { files: [new File(["%PDF-1.4"], "x.pdf", { type: "application/pdf" })] }),
    click: async (el: MiniDomElement | undefined) => {
      assert.ok(el, "botão esperado no cartão");
      await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
const isDisabled = (el: MiniDomElement | undefined) => {
  assert.ok(el, "o botão de autorizar está no cartão");
  return Boolean(propsOf(el).disabled);
};
const TECHNICAL = /\b(tenant|document_id|oficio|checkedLegacy|release|undefined|null)\b/;

for (const profile of ["legacy_yard_supervisor", "legacy_unit_manager", "manager", "tenant_admin"]) {
  test(`o cartao mostra o que falta, anexa e pede motivo (${profile})`, async () => {
    const server = serve();
    const view = await mount(profile);
    assert.match(view.text(), /Falta anexar o ofício de liberação, informar o número do documento\./);
    assert.equal(isDisabled(view.register()), true);
    assert.equal(view.field("release-same-person-reason"), undefined, "quem não conferiu não vê o motivo");
    assert.doesNotMatch(view.text(), TECHNICAL);

    await view.attach();
    assert.deepEqual(server.uploads, [{ entity_type: "custody_document", entity_id: PID, document_type: "oficio" }]);
    assert.equal(view.radios().length, 1);
    assert.equal(Boolean(propsOf(view.radios()[0]!).checked), true, "quem acabou de anexar já escolheu");
    assert.match(view.text(), /por Eu/);
    assert.match(view.text(), /Falta informar o número do documento\./);
    assert.equal(isDisabled(view.register()), true);

    await view.change(view.field("release-authority-reference"), { value: "OF-9" });
    assert.match(view.text(), /Tudo pronto para autorizar/);
    assert.equal(isDisabled(view.register()), false);
    await view.click(view.register());
    assert.deepEqual(server.approvals, [{ document_id: "doc-novo", authority_reference: "OF-9" }]);
    assert.match(view.text(), /Autorização registrada/);
    assert.equal(view.register(), undefined, "autorizado, não há o que repetir");
    assert.doesNotMatch(view.text(), /sem documento|mesma pessoa/);
    await view.unmount();
  });
}

test("o cartao mostra o que falta, anexa e pede motivo (escolha e motivo)", async () => {
  const server = serve({ documentType: "mandado", documents: [old, { ...old, id: "doc-2" }], checkedLegacy: true });
  const view = await mount("legacy_yard_supervisor");
  assert.match(view.text(), /Mandado judicial/);
  assert.deepEqual(view.radios().map((el) => Boolean(propsOf(el).checked)), [false, false], "documento que já estava lá a pessoa escolhe");
  assert.match(view.text(), /Falta escolher o mandado judicial, informar o número do documento, escrever o motivo de autorizar sozinho\./);
  await view.change(view.radios()[1], {});
  await view.change(view.field("release-authority-reference"), { value: "M-1" });
  for (const value of ["   ", "ab", "..."]) {
    await view.change(view.field("release-same-person-reason"), { value });
    assert.equal(isDisabled(view.register()), true, `motivo "${value}"`);
  }
  await view.change(view.field("release-same-person-reason"), { value: "Só eu no plantão" });
  await view.click(view.register());
  assert.deepEqual(server.approvals, [{ document_id: "doc-2", same_person_reason: "Só eu no plantão", authority_reference: "M-1" }]);
  await view.unmount();
});

test("o cartao mostra o que falta, anexa e pede motivo (recusas)", async () => {
  const server = serve({ documents: [old] });
  const view = await mount("legacy_yard_supervisor");
  server.refuseUpload = [503, "scanner_unavailable"];
  await view.attach();
  assert.match(view.text(), /verificação de segurança dos arquivos está fora do ar.*Tente de novo/);
  server.refuseUpload = [415, "unsupported"];
  await view.attach();
  assert.match(view.text(), /PDF, JPG, PNG ou WEBP/);
  server.refuseUpload = null;

  const ready = async () => {
    await view.change(view.radios()[0], {});
    await view.change(view.field("release-authority-reference"), { value: "OF-1" });
  };
  for (const [status, reason, message] of [
    [422, "release_document_required", /documento escolhido não serve ou não está mais guardado/],
    [422, "authority_reference_required", /Informe o número do documento/],
    [409, "release_second_person_required", /peça a outra pessoa para autorizar ou escreva o motivo/],
    [404, "process_not_found", /não encontrado/],
  ] as const) {
    await ready();
    server.refuseApproval = [status, reason];
    const reads = server.reads;
    await view.click(view.register());
    assert.match(view.text(), message);
    assert.ok(server.reads > reads, "a recusa relê a liberação");
  }

  // O documento some (outra pessoa apagou): a escolha deixa de valer e o botão volta a esperar.
  await ready();
  server.approval!.documents = [];
  server.refuseApproval = [422, "release_document_required"];
  await view.click(view.register());
  assert.equal(view.radios().length, 0);
  assert.equal(isDisabled(view.register()), true);
  assert.match(view.text(), /Falta anexar o ofício/);
  await view.unmount();
});

test("o cartao mostra o que falta, anexa e pede motivo (selos e quem so consulta)", async () => {
  const approved = { status: "AUTHORIZED", authorityApprovedAt: "2026-12-01T12:00:00.000Z" };
  serve({}, { ...approved, approvedWithoutDocument: true });
  let view = await mount("manager");
  assert.match(view.text(), /Autorizada sem documento, antes da regra/);
  assert.equal(view.register(), undefined);
  await view.unmount();

  serve({ samePersonReason: "Só eu no plantão" }, { ...approved, approvedBySamePerson: true });
  view = await mount("manager");
  assert.match(view.text(), /Conferida e autorizada pela mesma pessoa/);
  assert.match(view.text(), /Motivo: Só eu no plantão/);
  await view.unmount();

  serve(null);
  view = await mount("legacy_yard_supervisor");
  assert.match(view.text(), /só autoriza a saída nos pátios em que trabalha/);
  assert.equal(view.register(), undefined);
  await view.unmount();

  serve(null);
  view = await mount("legacy_release_operator");
  assert.match(view.text(), /você não tem permissão para registrá-la/);
  assert.equal(view.register(), undefined);
  assert.equal(view.file(), undefined);
  await view.unmount();
});
