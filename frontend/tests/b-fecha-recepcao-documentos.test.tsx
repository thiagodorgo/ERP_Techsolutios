// B-FECHA-RECEPCAO-TELA (F3, T-REC-08) — o documento exigido se anexa na própria linha do requisito. Painel REAL, com as
// permissões do perfil lidas do catálogo do servidor; só o fetch é dublê, com estado.
import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog";
import { custodyDocumentRequirementRule } from "../../src/modules/release/release-document-requirements";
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
const { DOCUMENT_TYPE_BY_REQUIREMENT } = await import("../src/modules/patios/release/components/DocumentoExigido");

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
const check = (code: string, label: string) => ({ id: `check-${code}`, code, label, required: true, satisfied: false, note: null, attachmentId: null });

type Upload = { entityType: unknown; entityId: unknown; documentType: unknown; key: string; name: string };

function serve(codes: readonly (readonly [string, string])[]) {
  const server = {
    checks: codes.map(([code, label]) => check(code, label)),
    uploads: [] as Upload[],
    refuseUpload: null as [number, string] | null,
    reads: 0,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
    if (path === BASE) {
      server.reads += 1;
      return json(200, { data: RELEASE, checks: server.checks, approval: null });
    }
    if (path === "/attachments" && init?.method === "POST") {
      const form = init.body as FormData;
      const documentType = form.get("document_type") as never;
      server.uploads.push({
        entityType: form.get("entity_type"), entityId: form.get("entity_id"), documentType,
        key: String(form.get("client_action_id") ?? ""), name: (form.get("file") as File).name,
      });
      if (server.refuseUpload) return refuse(...server.refuseUpload);
      // A mesma regra do servidor: é o tipo do documento que cumpre o requisito.
      const rule = custodyDocumentRequirementRule(documentType);
      if (rule.mode === "satisfies") server.checks = server.checks.map((item) => (item.code === rule.requirementCode ? { ...item, satisfied: true } : item));
      return json(201, { data: { id: `doc-${server.uploads.length}`, entityType: "custody_document", entityId: PID, fileName: "x.pdf", status: "stored", uploadedAt: "2026-12-22T12:00:00.000Z" } });
    }
    return refuse(404, "not_found");
  }) as typeof fetch;
  return server;
}

async function mount(profile: string, without: readonly string[] = []) {
  const permissions = [...(ROLE_PERMISSIONS as Record<string, readonly string[]>)[profile]!].filter((item) => !without.includes(item));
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
  const rows = () => all((el) => el.getAttribute("role") === "listitem", all((el) => el.getAttribute("data-liberacao-secao") === "requisitos")[0]!);
  const row = (label: string) => {
    const found = rows().find((item) => text(item).includes(label));
    assert.ok(found, `linha do requisito "${label}"`);
    return found;
  };
  const button = (label: string, name: string) => all((el) => el.localName === "button" && text(el).trim() === name, row(label))[0];
  const file = (label: string) => all((el) => el.localName === "input" && propsOf(el).type === "file", row(label))[0];
  const change = async (el: MiniDomElement | undefined, target: Record<string, unknown>) => {
    assert.ok(el, "campo esperado");
    await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target }));
    await settle();
  };
  return {
    rows,
    text: (label: string) => text(row(label)),
    button,
    file,
    field: (id: string) => all((el) => el.getAttribute("id") === id)[0],
    change,
    choose: (label: string, picked: File) => change(file(label), { files: [picked] }),
    click: async (el: MiniDomElement | undefined) => {
      assert.ok(el, "botão esperado");
      await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const pdf = (name = "documento.pdf") => new File(["%PDF-1.4"], name, { type: "application/pdf" });
const DOCUMENTS = [
  ["OWNERSHIP_PROOF", "Comprovante de propriedade", "crlv"],
  ["AUTHORITY_RELEASE", "Autorização do órgão", "oficio"],
  ["JUDICIAL_RELEASE", "Autorização judicial", "mandado"],
] as const;
const ALL = [...DOCUMENTS.map(([code, label]) => [code, label] as const), ["YARD_EXIT_INSPECTION", "Vistoria de saída"], ["CODIGO_NOVO", "Requisito sem regra"]] as const;

test("T-REC-08: a tabela da tela é a regra do servidor, e só ela", () => {
  assert.deepEqual(DOCUMENT_TYPE_BY_REQUIREMENT, Object.fromEntries(DOCUMENTS.map(([code, , type]) => [code, type])));
  for (const [code, type] of Object.entries(DOCUMENT_TYPE_BY_REQUIREMENT)) {
    assert.deepEqual(custodyDocumentRequirementRule(type), { mode: "satisfies", requirementCode: code });
  }
});

test("T-REC-08: CRLV, ofício e mandado com o tipo certo; a lista relida mostra cumprido; vistoria de saída sem botão", async () => {
  const server = serve(ALL);
  const view = await mount("legacy_yard_operator");
  assert.match(view.text("Vistoria de saída"), /Depende da vistoria de saída\./);
  assert.doesNotMatch(view.text("Vistoria de saída"), /documento/i);
  assert.equal(view.file("Vistoria de saída"), undefined);
  assert.equal(view.file("Requisito sem regra"), undefined);

  for (const [index, [, label, type]] of DOCUMENTS.entries()) {
    assert.match(view.text(label), /Pendente/);
    assert.ok(view.button(label, "Anexar documento"));
    const reads = server.reads;
    await view.choose(label, pdf());
    const sent = server.uploads[index]!;
    assert.deepEqual([sent.entityType, sent.entityId, sent.documentType], ["custody_document", PID, type]);
    assert.match(sent.key, /^[A-Za-z0-9._:-]{1,120}$/);
    assert.ok(server.reads > reads, "relê a liberação");
    assert.match(view.text(label), /Documento anexado/);
    assert.ok(view.button(label, "Enviar outro"));
    assert.equal(view.button(label, "Anexar documento"), undefined);
  }
  await view.choose("Autorização judicial", pdf("novo.pdf"));
  assert.equal(new Set(server.uploads.map((item) => item.key)).size, 4, "cada arquivo escolhido tem a sua chave");
  await view.unmount();
});

test("T-REC-08: sem permissão de anexar, o aviso no lugar do botão", async () => {
  serve(ALL);
  const view = await mount("legacy_yard_operator", ["impound:create"]);
  assert.match(view.text("Autorização judicial"), /Você não pode anexar documentos deste veículo\. Peça a quem cuida do pátio\./);
  assert.equal(view.file("Autorização judicial"), undefined);
  assert.equal(view.button("Autorização judicial", "Anexar documento"), undefined);
  assert.doesNotMatch(view.text("Vistoria de saída"), /anexar/i);
  await view.unmount();
});

test("T-REC-08: administrador sem a chave literal não vê o botão (o servidor não tem atalho)", async () => {
  serve(ALL);
  const view = await mount("platform_admin", ["impound:create"]);
  assert.match(view.text("Autorização judicial"), /Você não pode anexar documentos deste veículo/);
  assert.equal(view.button("Autorização judicial", "Anexar documento"), undefined);
  await view.unmount();
});

test("T-REC-08: código com nome de propriedade herdada não ganha botão", async () => {
  serve([["constructor", "Requisito herdado"], ["toString", "Outro herdado"]]);
  const view = await mount("legacy_yard_operator");
  for (const label of ["Requisito herdado", "Outro herdado"]) {
    assert.equal(view.file(label), undefined);
    assert.equal(view.button(label, "Anexar documento"), undefined);
  }
  await view.unmount();
});

test("T-REC-08: recusa mantém o arquivo escolhido e o reenvio repete a mesma chave", async () => {
  const server = serve(ALL);
  const view = await mount("legacy_yard_operator");
  server.refuseUpload = [503, "scanner_unavailable"];
  await view.choose("Autorização do órgão", pdf("oficio-12.pdf"));
  assert.match(view.text("Autorização do órgão"), /verificação de segurança dos arquivos está fora do ar/);
  assert.match(view.text("Autorização do órgão"), /oficio-12\.pdf/);
  assert.match(view.text("Autorização do órgão"), /Pendente/);

  server.refuseUpload = null;
  await view.click(view.button("Autorização do órgão", "Tentar de novo"));
  assert.equal(server.uploads.length, 2);
  assert.deepEqual(server.uploads[1], server.uploads[0], "mesmo arquivo, mesmo tipo, mesma chave");
  assert.match(view.text("Autorização do órgão"), /Documento anexado/);
  assert.equal(view.button("Autorização do órgão", "Tentar de novo"), undefined);

  // A resposta se perdeu e o arquivo já está guardado: o servidor recusa a repetição, e a tela relê em vez de reclamar.
  server.refuseUpload = [409, "already_uploaded"];
  const reads = server.reads;
  await view.choose("Autorização judicial", pdf());
  assert.ok(server.reads > reads);
  assert.doesNotMatch(view.text("Autorização judicial"), /não foi guardado|Tentar de novo/);
  await view.unmount();
});

test("T-REC-08: tipo e tamanho são conferidos antes de enviar", async () => {
  const server = serve(ALL);
  const view = await mount("legacy_yard_operator");
  await view.choose("Autorização judicial", new File(["x"], "planilha.xlsx", { type: "application/vnd.ms-excel" }));
  assert.match(view.text("Autorização judicial"), /Envie o documento em PDF, JPG, PNG ou WEBP\./);
  const big = pdf("grande.pdf");
  Object.defineProperty(big, "size", { value: 10 * 1024 * 1024 + 1 });
  await view.choose("Autorização judicial", big);
  assert.match(view.text("Autorização judicial"), /O arquivo passa de 10 MB/);
  assert.equal(server.uploads.length, 0);
  assert.equal(view.button("Autorização judicial", "Tentar de novo"), undefined);
  await view.unmount();
});

test("T-REC-08: o que foi digitado em quem retira continua depois da releitura", async () => {
  serve(ALL);
  const view = await mount("legacy_yard_operator");
  await view.change(view.field("release-contact-recipientCity"), { value: "Cidade digitada" });
  await view.choose("Comprovante de propriedade", pdf());
  assert.match(view.text("Comprovante de propriedade"), /Documento anexado/);
  assert.equal(propsOf(view.field("release-contact-recipientCity")!).value, "Cidade digitada");
  await view.unmount();
});
