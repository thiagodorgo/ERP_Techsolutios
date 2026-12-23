// B-LEG-M12-11 — A-01 (conf-pr665-7-28): o round-trip do perfil cadastral da filial. O DTO REAL de
// lista passa pelo adapter, abre o modal de edição e volta como PATCH. Alterar SOMENTE o nome tem de
// preservar os campos cadastrais (17 no B-LEG-M12-11; 19 desde o B-LEG-M12-11b, com `cnpj` e
// `companyEmail`) — sem o conserto no `toBranchListDto` eles chegavam vazios e o PATCH os gravava
// como null (perda de dado). Provedor falso via `globalThis.fetch`, sem chamada real.

import assert from "node:assert/strict";
import test, { after } from "node:test";

import { toBranchDto, toBranchListDto } from "../../src/modules/branches/branch.dto";
import type { Branch } from "../../src/modules/branches/branch.types";
import { adaptBranchesResponse } from "../src/modules/registry/branches/branches.adapter";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { BranchFormModal } = await import("../src/modules/registry/branches/components/BranchFormModal");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async () => {
  for (let step = 0; step < 8; step += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const PROFILE = {
  cnpj: "11222333000181",
  tradeName: "Techsolutions Zona Sul",
  stateRegistration: "123456789",
  phone: "1133334444",
  companyEmail: "financeiro@techsolutions.example",
  postalCode: "01001000",
  street: "Praça da Sé",
  number: "100",
  complement: "Sala 12",
  district: "Sé",
  city: "São Paulo",
  cityIbge: "3550308",
  state: "SP",
  contactName: "Responsável da filial",
  contactEmail: "contato@techsolutions.example",
  contactPhone: "11988887777",
  accountantName: "Contador da filial",
  accountantEmail: "contador@techsolutions.example",
  accountantPhone: "1132221111",
} as const;

type ProfileField = keyof typeof PROFILE;

const CONTROLS: readonly { readonly field: ProfileField; readonly label?: string; readonly id?: string }[] = [
  { field: "tradeName", label: "Nome fantasia" },
  { field: "stateRegistration", label: "Inscrição estadual" },
  { field: "phone", label: "Telefone" },
  { field: "companyEmail", label: "E-mail da empresa" },
  { field: "postalCode", id: "address-cep" },
  { field: "street", id: "address-logradouro" },
  { field: "number", id: "address-numero" },
  { field: "complement", id: "address-complemento" },
  { field: "district", id: "address-bairro" },
  { field: "city", id: "address-cidade" },
  { field: "cityIbge", id: "address-ibge" },
  { field: "state", id: "address-uf" },
  { field: "contactName", label: "Contato" },
  { field: "contactEmail", label: "E-mail do contato" },
  { field: "contactPhone", label: "Telefone do contato" },
  { field: "accountantName", label: "Contador" },
  { field: "accountantEmail", label: "E-mail do contador" },
  { field: "accountantPhone", label: "Telefone do contador" },
];

const BRANCH: Branch = {
  id: "fil-sp-01",
  tenantId: "ten-industrial-01",
  name: "São Paulo — Zona Sul",
  code: "SP-01",
  kind: "FILIAL",
  status: "active",
  logoAttachmentId: null,
  createdAt: new Date("2026-06-01T00:00:00.000Z"),
  updatedAt: new Date("2026-06-02T00:00:00.000Z"),
  ...PROFILE,
};

const NEW_NAME = "São Paulo — Zona Sul Atualizada";

function json(status: number, data: unknown) {
  return new Response(JSON.stringify(status >= 400 ? { error: data } : { data }), { status, headers: { "content-type": "application/json" } });
}

let cleanup: (() => Promise<void>) | null = null;
after(async () => {
  if (cleanup) await cleanup();
});

async function mountEdit(fetchImpl: typeof fetch) {
  if (cleanup) await cleanup();
  globalThis.fetch = fetchImpl;
  const listDto = toBranchListDto({ items: [BRANCH], total: 1, limit: 20, offset: 0 });
  const data = adaptBranchesResponse({ data: listDto }, "api");
  assert.equal(data.items.length, 1, "a lista adaptada traz a filial");
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(React.createElement(BranchFormModal as never, { branch: data.items[0], context: {}, onClose: () => undefined, onSaved: () => undefined }));
  });
  await settle();
  const unmount = async () => {
    cleanup = null;
    await act(async () => root.unmount());
    container.parentNode?.removeChild(container);
  };
  cleanup = unmount;
  return { container, unmount };
}

function control(container: MiniDomElement, target: { readonly label?: string; readonly id?: string }): MiniDomElement {
  if (target.id) {
    const byId = elements(container, (element) => element.localName === "input" && element.getAttribute("id") === target.id)[0];
    assert.ok(byId, `campo ${target.id} presente no modal`);
    return byId;
  }
  const field = elements(container, (element) => element.localName === "label").find((element) => {
    const caption = elements(element, (child) => child.localName === "span")[0];
    return caption ? text(caption).trim() === target.label : false;
  });
  assert.ok(field, `campo ${target.label} presente no modal`);
  const input = elements(field, (element) => element.localName === "input")[0];
  assert.ok(input, `input do campo ${target.label}`);
  return input;
}

async function change(element: MiniDomElement, value: string) {
  await act(async () => {
    (propsOf(element).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } });
  });
  await settle();
}

test("editar a filial preserva os 19 campos cadastrais vindos da lista", async () => {
  const calls: { url: string; method: string; body: Record<string, unknown> }[] = [];
  const page = await mountEdit((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "PATCH" && url.includes("/branches/fil-sp-01")) {
      calls.push({ url, method, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return json(200, toBranchDto({ ...BRANCH, name: NEW_NAME }));
    }
    return json(599, { code: "sem_fixture" });
  }) as typeof fetch);
  try {
    for (const target of CONTROLS) {
      assert.equal(
        String(propsOf(control(page.container, target)).value),
        PROFILE[target.field],
        `o campo ${target.field} abre com o valor já salvo`,
      );
    }

    // B-LEG-M12-11b — o CNPJ abre MASCARADO (o backend guarda os 14 dígitos; a máscara é exibição).
    assert.equal(
      String(propsOf(control(page.container, { id: "branch-field-cnpj" })).value),
      "11.222.333/0001-81",
      "o campo CNPJ abre com o valor salvo mascarado",
    );

    await change(control(page.container, { id: "branch-field-name" }), NEW_NAME);
    const form = elements(page.container, (element) => element.localName === "form")[0];
    assert.ok(form, "formulário de edição presente");
    await act(async () => {
      (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} });
    });
    await settle();

    assert.equal(calls.length, 1, "um PATCH de edição enviado");
    const patch = calls[0];
    assert.equal(patch.body.name, NEW_NAME, "o nome novo vai no PATCH");
    assert.equal(patch.body.status, "active", "a situação preservada vai no PATCH");
    for (const target of CONTROLS) {
      assert.equal(
        patch.body[target.field],
        PROFILE[target.field],
        `o PATCH preserva ${target.field} (recebido: ${JSON.stringify(patch.body[target.field])})`,
      );
    }
    assert.equal(patch.body.cnpj, PROFILE.cnpj, "o PATCH preserva cnpj (14 dígitos, sem máscara)");
  } finally {
    await page.unmount();
  }
});
