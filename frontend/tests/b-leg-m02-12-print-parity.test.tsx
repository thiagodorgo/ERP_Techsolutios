import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M02-12 — T-12D-08 (versão e código não movem o molde) e T-12D-09 (assinatura e carteira só no papel).
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { EntryInspectionSheet, entryInspectionImageSlots } = await import("../src/modules/patios/processes/components/documents/EntryInspectionSheet");
const { ExitDocumentSheet } = await import("../src/modules/patios/processes/components/documents/ExitDocumentPrint");
const { ExitInspectionTermModal } = await import("../src/modules/patios/processes/components/documents/ExitInspectionTermModal");
const { URL: BrowserUrl } = globalThis;
const h = React.createElement;

async function mount(node: React.ReactNode) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await React.act(async () => root.render(node));
  return { container, unmount: async () => { await React.act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}
const images = (root: MiniDomNode) => elements(root, (el) => el.localName === "image" || el.localName === "img")
  .map((el) => el.getAttribute("href") ?? el.getAttribute("src"));

const yard = { name: "Pátio Exemplo", street: "Rua Exemplo", number: "10", neighborhood: "Centro", city: "Cidade Exemplo", state: "SP", timezone: "America/Sao_Paulo" };
const transport = {
  documentType: "TRANSPORT_AUTHORIZATION", documentTypeLabel: "Autorização de Transporte", issuedAt: "2026-12-20T14:00:00.000Z", personalData: false, party: null,
  process: { id: "p1", status: "RELEASED", statusLabel: "Liberado", vehiclePlate: "SYN0A01", vehicleChassis: "CH1", vehicleRenavam: "1", vehicleBrand: "Marca",
    vehicleModel: "Modelo", vehicleColor: "Prata", vehicleYear: "2020", authorityCaseNumber: "", yardId: "y1" },
  print: { issuer: { legalName: "Filial Exemplo", document: "" }, yard, vehicleTypeName: "Automóvel", issuedDateLong: "20 de Dezembro de 2026",
    letterhead: { branchId: null, hasLogo: false, address: "Rua Exemplo, 10", phone: "", email: "" }, ombudsman: { phone: "", email: "" } },
} as const;

test("T-12D-08: versão e código entram abaixo do molde da autorização, sem mover nem trocar nada dele", async () => {
  const issue = { documentId: "d1", documentType: "TRANSPORT_AUTHORIZATION", version: 3, qrCode: "codigo-opaco", issuedAt: transport.issuedAt, payload: transport } as const;
  const plain = await mount(h(ExitDocumentSheet, { payload: transport, logoUrl: null }));
  const issued = await mount(h(ExitDocumentSheet, { payload: transport, logoUrl: null, issue }));
  const groups = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("data-grupo") !== null);
  const draw = (root: MiniDomNode) => groups(root).filter((group) => group.getAttribute("data-grupo") !== "verificacao")
    .flatMap((group) => elements(group, (el) => ["text", "rect", "line", "image"].includes(el.localName))
      .map((el) => [el.localName, ...["x", "y", "x1", "y1", "x2", "y2", "width", "height", "font-size", "font-weight"].map((name) => el.getAttribute(name)), text(el)]));
  assert.ok(draw(plain.container).length > 30);
  assert.deepEqual(draw(issued.container), draw(plain.container));
  assert.equal(groups(plain.container).some((group) => group.getAttribute("data-grupo") === "verificacao"), false);
  const [check] = groups(issued.container).filter((group) => group.getAttribute("data-grupo") === "verificacao");
  assert.ok(check);
  assert.match(text(check), /Versão 3/);
  assert.equal(text(check).includes("codigo-opaco"), false, "o código fica só no desenho");
  // A última linha do molde é a das assinaturas (y = 445).
  assert.ok(Number(/translate\(\d+ (\d+)\)/.exec(check.getAttribute("transform") ?? "")?.[1]) > 445 + 100, "versão e código invadem o molde");
  await plain.unmount();
  await issued.unmount();
});

test("T-12D-09 entrada: assinatura e carteira ficam fora da tela e saem no papel, no lugar do molde", async () => {
  const position = (x: number) => ({ x, y: 740, width: 200, height: 35 });
  const print = {
    title: "CHECKLIST DE ENTRADA DO VEÍCULO", header: [], hasLogo: false, logo: { x: 20, y: 15, width: 70, height: 70 },
    vehicleTitle: "Dados do Veículo", vehicle: [], inspectionTitle: "Dados da Vistoria", legend: "", inspection: [],
    observationsLabel: "Observação", observations: "Risco na porta direita, conferido com o condutor.", photos: [], hasCard: true,
    signatures: [
      { label: "Assinatura do Vistoriador", name: null, image: position(45), available: true },
      { label: "Assinatura do Condutor", name: null, image: position(340), available: true },
    ],
  } as unknown as Parameters<typeof EntryInspectionSheet>[0]["print"];
  assert.deepEqual(entryInspectionImageSlots(print), ["assinatura-0", "assinatura-1", "carteira"]);
  const files = new Map([["assinatura-0", "blob:a0"], ["assinatura-1", "blob:a1"], ["carteira", "blob:carteira"]]);
  const screen = await mount(h(EntryInspectionSheet, { print, images: files }));
  assert.deepEqual(images(screen.container), []);
  assert.match(text(screen.container), /Assinatura disponível na impressão/);
  const paper = await mount(h(EntryInspectionSheet, { print, images: files, identity: true }));
  assert.deepEqual(images(paper.container), ["blob:a0", "blob:a1", "blob:carteira"]);
  const [card] = elements(paper.container, (el) => el.getAttribute("href") === "blob:carteira");
  assert.deepEqual(["x", "y", "width", "height"].map((name) => card.getAttribute(name)), ["45", "620", "120", "72"]);
  const [note] = elements(paper.container, (el) => el.localName === "div" && text(el).startsWith("Risco na porta"));
  assert.equal((propsOf(note).style as { textAlign?: string }).textAlign, "justify");
  await screen.unmount();
  await paper.unmount();
});

for (const layout of ["posicionado", "histórico"] as const) {
  test(`T-12D-09 saída (${layout}): a assinatura não aparece na prévia e sai no papel`, async (t) => {
    const signatures = [
      { label: "Assinatura do Vistoriador", name: "Vistoriador", status: "signed", attachmentId: "assinatura-1" },
      { label: "Assinatura do Condutor", name: "Condutor", status: "signed", attachmentId: "assinatura-2" },
    ];
    const print = { title: "VISTORIA DE SAÍDA", signatures, photos: [{ label: "Frente", attachmentId: "foto-1", page: 1, x: 30, y: 400, width: 100, height: 80 }],
      ...(layout === "posicionado" ? { pages: 2 } : {}), inspection: { fields: [], observation: "Sem avaria nova." } };
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/issue-and-print")) return Response.json({ data: { document: { documentId: "termo", documentType: "EXIT_INSPECTION_TERM",
        payload: { sourceAct: { kind: "EXIT_CHECKLIST_RUN", id: "run" }, documentFields: { print } } } } }, { status: 201 });
      const id = /(foto-1|assinatura-[12])/.exec(url)?.[1];
      assert.ok(id, url);
      return new Response(new Blob([id], { type: "image/png" }), { status: 200, headers: { "content-type": "image/png" } });
    });
    const names = new Map<unknown, string>();
    t.mock.method(BrowserUrl, "createObjectURL", (blob: Blob) => { const url = `blob:${blob.size === 6 ? "foto" : "assinatura"}`; names.set(blob, url); return url; });
    t.mock.method(BrowserUrl, "revokeObjectURL", () => undefined);
    const view = await mount(h(ExitInspectionTermModal, { context: { tenantId: "org-1", role: "tenant_admin", permissions: [] }, processId: "p1", onClose() {}, onIssued() {} }));
    const [issue] = elements(dom.doc.body, (el) => el.localName === "button" && text(el) === "Emitir termo");
    await React.act(async () => (propsOf(issue).onClick as () => void)());
    for (let turn = 0; turn < 10; turn += 1) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    const [paper] = elements(dom.doc.body, (el) => el.getAttribute("class") === "vistoria-saida-print");
    assert.ok(paper);
    assert.deepEqual(images(paper).filter((url) => url === "blob:assinatura").length, 2);
    const inPaper = new Set<MiniDomElement>(elements(paper, () => true));
    const onScreen = elements(dom.doc.body, (el) => !inPaper.has(el) && el !== paper);
    const urls = onScreen.map((el) => el.getAttribute("href") ?? el.getAttribute("src")).filter(Boolean);
    assert.ok(urls.includes("blob:foto"), "a foto do veículo continua na prévia");
    assert.equal(urls.includes("blob:assinatura"), false);
    assert.equal(onScreen.filter((el) => ["text", "p"].includes(el.localName) && text(el).includes("Assinatura disponível na impressão")).length, 2);
    assert.match(text(paper), /Dados da Vistoria/);
    assert.doesNotMatch(text(paper), /Dados do Vistoria|disponível na impressão/);
    await view.unmount();
  });
}

test("T-12D-07: a observação dos termos de vistoria sai justificada", () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.match(css, /\.vistoria-saida-impresso__observacao \{[^}]*text-align: justify;/);
});
