import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// Editar prestador/reboque antigo incompleto não trava a tela: a validação completa vale para CRIAR; na edição só se
// valida o que a pessoa mudou, e o PATCH leva só o que mudou.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const sent: Array<{ method: string; url: string; body: unknown }> = [];
Object.defineProperty(globalThis, "fetch", {
  configurable: true,
  value: async (input: unknown, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    if (method !== "GET") sent.push({ method, url, body: init?.body ? JSON.parse(init.body) : undefined });
    const data = method === "GET" ? { items: [], pagination: { limit: 20, offset: 0, total: 0 } } : { id: "x", name: "x", plate: "AAA1A11" };
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
  },
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { SupplierFormModal } = await import("../src/modules/registry/suppliers/components/SupplierFormModal");
const { ReboqueFormModal } = await import("../src/modules/fleet/reboques/components/ReboqueFormModal");

const { BranchFormModal } = await import("../src/modules/registry/branches/components/BranchFormModal");

const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

async function mount(element: React.ReactElement) {
  sent.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      <AuthProvider><TenantProvider><PermissionProvider>{element}</PermissionProvider></TenantProvider></AuthProvider>,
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

const find = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match)[0]!;
const byId = (root: MiniDomNode, id: string) => find(root, (el) => el.getAttribute("id") === id);
const checkbox = (root: MiniDomNode, label: string) =>
  find(root, (el) => el.localName === "input" && propsOf(el).type === "checkbox" && text(el.parentNode!).includes(label));

async function change(el: MiniDomElement, target: Record<string, unknown>) {
  await act(async () => (propsOf(el).onChange as (e: unknown) => void)({ target, currentTarget: target }));
  await settle();
}

async function submit(container: MiniDomNode) {
  const form = find(container, (el) => el.localName === "form");
  await act(async () => (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
}

const legacy = { id: "s1", name: "Antigo", document: null, email: null, phone: null, address: null, category: null, notes: null, status: "active", isActive: true, isWorkshop: false, workshopSpecialties: [], createdAt: "2026-01-01" };
const complete = { ...legacy, name: "Completo", document: "12345678000190", phone: "11999990000" };
const supplierModal = (supplier: unknown) =>
  React.createElement(SupplierFormModal, { supplier: supplier as never, context: {}, onClose: () => undefined, onSaved: () => undefined });
const reboque = { id: "r1", plate: "AAA1A11", kind: "RAMPA", isActive: true, supplierId: "s1", yardId: "y1", authorizedUntil: null, createdAt: "2026-01-01" };
const reboqueModal = (value: unknown) =>
  React.createElement(ReboqueFormModal, { reboque: value as never, context: {}, onClose: () => undefined, onSaved: () => undefined });

test("prestador antigo incompleto: desativar salva e o PATCH leva só o que mudou", async () => {
  const { container, unmount } = await mount(supplierModal(legacy));
  await change(checkbox(container, "Fornecedor ativo"), { checked: false });
  await submit(container);
  assert.deepEqual(sent.map((c) => c.body), [{ isActive: false }]);
  await unmount();
});

test("prestador antigo incompleto: mudar o nome não exige completar o resto", async () => {
  const { container, unmount } = await mount(supplierModal(legacy));
  await change(byId(container, "supplier-field-name"), { value: "Antigo 2" });
  await submit(container);
  assert.deepEqual(sent.map((c) => c.body), [{ name: "Antigo 2" }]);
  await unmount();
});

test("prestador: apagar o documento ou o último pátio/filial segue recusado", async () => {
  const semDoc = await mount(supplierModal({ ...complete, accessScopes: [{ type: "YARD", resourceId: "y1" }] }));
  await change(byId(semDoc.container, "supplier-field-document"), { value: "" });
  await submit(semDoc.container);
  assert.deepEqual(sent, []);
  assert.ok(text(semDoc.container).includes("Documento é obrigatório."));
  await semDoc.unmount();

  const semPatio = await mount(supplierModal({ ...complete, accessScopes: [{ type: "YARD", resourceId: "y1" }, { type: "AUTHORITY", resourceId: "o1" }] }));
  await change(checkbox(semPatio.container, "(vínculo existente)"), { checked: false });
  await submit(semPatio.container);
  assert.deepEqual(sent, []);
  assert.ok(text(semPatio.container).includes("Vincule ao menos um pátio ou filial."));
  await semPatio.unmount();
});

test("reboque: antigo sem fornecedor nem pátio desativa; retirar o fornecedor ou o pátio é recusado na tela", async () => {
  const antigo = await mount(reboqueModal({ ...reboque, supplierId: null, yardId: null }));
  await change(checkbox(antigo.container, "Reboque ativo"), { checked: false });
  await submit(antigo.container);
  assert.deepEqual(sent.map((c) => c.body), [{ isActive: false }]);
  await antigo.unmount();

  for (const id of ["reboque-supplier", "reboque-yard"]) {
    const modal = await mount(reboqueModal(reboque));
    await change(byId(modal.container, id), { value: "" });
    await submit(modal.container);
    assert.deepEqual(sent, [], id);
    assert.ok(text(modal.container).includes("não podem ser retirados"), id);
    await modal.unmount();
  }
});

test("reboque: mudar validade envia a data originalmente lida", async () => {
  const modal = await mount(reboqueModal({ ...reboque, authorizedUntil: "2099-01-10T23:59:59.999-03:00" }));
  await change(byId(modal.container, "reboque-authorized-until"), { value: "2099-02-12" });
  await submit(modal.container);
  assert.deepEqual(sent.map((call) => call.body), [{ authorizedUntil: "2099-02-12", expected_authorized_until: "2099-01-10" }]);
  await modal.unmount();
});
const filial = { id: "f1", tenantId: "t1", kind: "FILIAL", name: "Antiga", code: "OLD", status: "active", cnpj: null, tradeName: null, stateRegistration: null, phone: null, companyEmail: null, postalCode: null, street: null, number: null, complement: null, district: null, city: null, cityIbge: null, state: null, contactName: null, contactEmail: null, contactPhone: null, accountantName: null, accountantEmail: null, accountantPhone: null, logoAttachmentId: null };
const filialModal = (branch: unknown) =>
  React.createElement(BranchFormModal, { branch: branch as never, context: {}, onClose: () => undefined, onSaved: () => undefined });

test("filial antiga sem CNPJ: mudar o nome salva; CNPJ inválido e CNPJ apagado são recusados", async () => {
  const antiga = await mount(filialModal(filial));
  await change(byId(antiga.container, "branch-field-name"), { value: "Antiga 2" });
  await submit(antiga.container);
  assert.deepEqual(sent.map((c) => [c.method, (c.body as { name: string; cnpj: unknown }).name, (c.body as { cnpj: unknown }).cnpj]), [["PATCH", "Antiga 2", undefined]]);
  await antiga.unmount();

  for (const [branch, value, message] of [
    [filial, "11222333000182", "CNPJ inválido"],
    [{ ...filial, cnpj: "11222333000181" }, "", "CNPJ é obrigatório."],
  ] as const) {
    const modal = await mount(filialModal(branch));
    await change(byId(modal.container, "branch-field-cnpj"), { value });
    await submit(modal.container);
    assert.deepEqual(sent, [], message);
    assert.ok(text(modal.container).includes(message), message);
    await modal.unmount();
  }
});
