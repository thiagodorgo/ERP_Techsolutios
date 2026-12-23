import assert from "node:assert/strict";
import test, { after } from "node:test";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ReceivedDocumentsSection } = await import("../src/modules/patios/notifications/components/ReceivedDocumentsSection");

const context = { token: "synthetic-session", tenantId: "synthetic-org", permissions: ["impound:read"] };
const originalFetch = globalThis.fetch;
const originalRevoke = URL.revokeObjectURL;
const revoked: string[] = [];
URL.revokeObjectURL = (url) => { revoked.push(url); originalRevoke.call(URL, url); };
after(() => { globalThis.fetch = originalFetch; URL.revokeObjectURL = originalRevoke; });

const settle = async () => {
  for (let i = 0; i < 6; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const button = (container: MiniDomElement, label: RegExp) => elements(container, (el) => el.localName === "button" && label.test(text(el).trim()))[0];
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "ação de prévia ausente no dossiê");
  await React.act(async () => { (propsOf(el).onClick as () => void)(); });
  await settle();
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const pdf = () => new Response("%PDF-1.4\n% synthetic document\n%%EOF", { headers: { "content-type": "application/pdf" } });

async function mount(options: { status?: string; contentType?: string; reply?: () => Promise<Response> | Response; voided?: boolean } = {}) {
  dom.storage.clear();
  revoked.length = 0;
  setStoredAuthSession({ ...mockSession, accessToken: context.token, tenant: { id: context.tenantId, name: "Organização sintética" } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: context.tenantId, role: "tenant_admin", permissions: context.permissions }));
  const downloads: { url: string; headers: Headers }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/attachments/synthetic-pdf/download")) {
      downloads.push({ url, headers: new Headers(init?.headers) });
      return options.reply ? options.reply() : pdf();
    }
    if (url.includes("/received-documents")) return json({ items: [{
      id: "synthetic-document", processId: "synthetic-process", receivedOn: "2026-11-30", description: "Ofício sintético",
      createdAt: "2026-11-30T12:00:00Z", responseState: "NONE", voided: options.voided ?? false,
      voidedAt: options.voided ? "2026-12-01T12:00:00Z" : null,
    }] });
    if (url.includes("/attachments?")) return json({ items: [{
      id: "synthetic-pdf", entityType: "impound_received_document", entityId: "synthetic-document", fileName: "oficio-sintetico.pdf",
      contentType: options.contentType ?? "application/pdf", sizeBytes: 40, status: options.status ?? "stored", uploadedAt: "2026-11-30T12:00:00Z",
    }] });
    return json({ data: [] });
  };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await React.act(async () => root.render(
    <MemoryRouter><AuthProvider><TenantProvider>
      <ReceivedDocumentsSection processId="synthetic-process" context={context} canNotify={false} />
    </TenantProvider></AuthProvider></MemoryRouter>,
  ));
  await settle();
  const row = elements(container, (el) => el.localName === "tr" && text(el).includes("Ofício sintético"))[0];
  assert.ok(row, "ofício listado");
  await click(row);
  return { container, downloads, unmount: async () => {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  } };
}

test("F-01: ofício com PDF abre prévia no dossiê pelo download autenticado e libera a URL ao fechar", async () => {
  const page = await mount();
  try {
    assert.equal(page.downloads.length, 0, "não baixa o PDF antes da escolha");
    await click(button(page.container, /^Visualizar/));
    const frame = elements(page.container, (el) => el.localName === "iframe")[0];
    assert.ok(frame, "PDF embutido no dossiê");
    const url = String(propsOf(frame).src);
    assert.match(url, /^blob:/);
    assert.match(String(propsOf(frame).title), /oficio-sintetico.pdf/);
    assert.equal(page.downloads.length, 1);
    assert.equal(page.downloads[0]!.headers.get("Authorization"), "Bearer synthetic-session");
    assert.deepEqual(revoked, [], "URL permanece válida enquanto a prévia está aberta");
    await click(button(page.container, /^Fechar prévia/));
    assert.equal(elements(page.container, (el) => el.localName === "iframe").length, 0);
    assert.deepEqual(revoked, [url]);
  } finally { await page.unmount(); }
});

test("F-01: pendente, rejeitado, falha de verificação e formato não PDF não oferecem prévia", async () => {
  for (const options of [{ status: "pending_review" }, { status: "rejected" }, { status: "scan_failed" }, { contentType: "text/plain" }]) {
    const page = await mount(options);
    try {
      assert.equal(button(page.container, /^Visualizar/), undefined);
      assert.equal(page.downloads.length, 0);
    } finally { await page.unmount(); }
  }
});

test("F-01: recusa do servidor mostra falha sem conteúdo e permite tentar novamente", async () => {
  let attempts = 0;
  const page = await mount({ reply: () => ++attempts === 1
    ? new Response(JSON.stringify({ error: { message: "proibido", code: "FORBIDDEN" } }), { status: 403, headers: { "content-type": "application/json" } })
    : pdf() });
  try {
    await click(button(page.container, /^Visualizar/));
    assert.match(text(page.container), /Não foi possível visualizar o PDF/);
    assert.equal(elements(page.container, (el) => el.localName === "iframe").length, 0);
    await click(button(page.container, /^Tentar novamente/));
    assert.equal(elements(page.container, (el) => el.localName === "iframe").length, 1);
    assert.equal(page.downloads.length, 2);
  } finally { await page.unmount(); }
  assert.equal(revoked.length, 1, "desmontar libera a URL pronta");
});

test("F-01: resposta com outro tipo de conteúdo nunca entra no frame", async () => {
  const page = await mount({ reply: () => new Response("conteúdo sintético", { headers: { "content-type": "text/html" } }) });
  try {
    await click(button(page.container, /^Visualizar/));
    assert.match(text(page.container), /Não foi possível visualizar o PDF/);
    assert.equal(elements(page.container, (el) => el.localName === "iframe").length, 0);
    assert.equal(revoked.length, 1);
  } finally { await page.unmount(); }
});

test("F-01: fechar durante o carregamento descarta e libera a resposta tardia", async () => {
  let resolve!: (response: Response) => void;
  const reply = new Promise<Response>((done) => { resolve = done; });
  const page = await mount({ reply: () => reply });
  try {
    await click(button(page.container, /^Visualizar/));
    assert.ok(elements(page.container, (el) => propsOf(el)["aria-busy"] === "true").length > 0, "carregamento visível");
    await click(button(page.container, /^Fechar prévia/));
    await React.act(async () => { resolve(pdf()); });
    await settle();
    assert.equal(elements(page.container, (el) => el.localName === "iframe").length, 0);
    assert.equal(revoked.length, 1, "resposta fora da montagem não retém o PDF");
  } finally { await page.unmount(); }
});

test("F-01: troca da sessão remove a prévia; anulado continua legível sem ações de escrita", async () => {
  const page = await mount({ voided: true });
  try {
    await click(button(page.container, /^Visualizar/));
    assert.equal(elements(page.container, (el) => el.localName === "iframe").length, 1);
    assert.equal(button(page.container, /^Excluir|^Cadastrar Arquivo/), undefined);
    await React.act(async () => {
      setStoredAuthSession({ ...mockSession, accessToken: "synthetic-next-session" });
      dom.win.dispatchEvent({ type: "storage" });
    });
    await settle();
    assert.equal(elements(page.container, (el) => el.localName === "iframe").length, 0);
    assert.equal(revoked.length, 1);
  } finally { await page.unmount(); }
});
