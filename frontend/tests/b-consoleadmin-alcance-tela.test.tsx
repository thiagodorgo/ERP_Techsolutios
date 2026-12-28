// B-USUARIOS-POR-PATIO D1 (tela) — o administrador adicional do console só nasce com o alcance escolhido à mão.
import assert from "node:assert/strict";
import test from "node:test";

import React, { type ReactElement } from "react";

import { OrganizationAdminDialog } from "../src/modules/platform/components/OrganizationAdminDialog";
import { createTenantAdminUser } from "../src/modules/platform/platform.service";
import type { CreateTenantAdminInput } from "../src/modules/platform/platform.types";
import { ApiError } from "../src/services/api/client";
import { ORGANIZATION_A, jsonResponse } from "./helpers/plat-org.fixture";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } } });
const dom = installMiniDom();
const { createRoot } = await import("react-dom/client");
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => { for (let step = 0; step < 6; step += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

async function mount(element: ReactElement) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(element));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); container.parentNode?.removeChild(container); } };
}

const submitButton = (root: MiniDomElement) => elements(root, (element) => element.localName === "button" && text(element).includes("Criar administrador"))[0] as MiniDomElement;
const inputsOf = (root: MiniDomElement) => elements(root, (element) => element.localName === "input") as MiniDomElement[];
const radioOf = (root: MiniDomElement) => inputsOf(root).find((input) => propsOf(input).type === "radio") as MiniDomElement;
const fire = async (element: MiniDomElement, prop: string, value?: unknown) => { await act(async () => { await (propsOf(element)[prop] as (event: unknown) => unknown)(value); }); await settle(); };

async function filled(onConfirm: (input: CreateTenantAdminInput) => Promise<never>) {
  const page = await mount(<OrganizationAdminDialog organization={ORGANIZATION_A} onClose={() => undefined} onDone={() => undefined} onConfirm={onConfirm} />);
  await fire(inputsOf(page.container)[0]!, "onChange", { currentTarget: { value: " Ada " } });
  await fire(inputsOf(page.container)[1]!, "onChange", { currentTarget: { value: "ada@example.invalid" } });
  return page;
}

test("o alcance nasce desmarcado e sem ele nada é criado", async () => {
  const sent: CreateTenantAdminInput[] = [];
  const page = await filled(async (input) => { sent.push(input); throw new ApiError(500, "erro"); });
  assert.match(text(page.container), /Organização inteira/);
  assert.match(text(page.container), /todos os pátios/);
  assert.equal(propsOf(radioOf(page.container)).checked, false);
  assert.equal(propsOf(submitButton(page.container)).disabled, true);
  await fire(submitButton(page.container), "onClick");
  assert.equal(sent.length, 0);

  await fire(radioOf(page.container), "onChange", { currentTarget: { checked: true } });
  assert.equal(propsOf(submitButton(page.container)).disabled, false);
  await fire(submitButton(page.container), "onClick");
  assert.deepEqual(sent, [{ name: "Ada", email: "ada@example.invalid", accessScope: "ORGANIZATION" }]);
  await page.unmount();
});

test("o corpo que chega ao servidor leva o alcance", async () => {
  const calls: { url: string; body: unknown }[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return jsonResponse({ data: { user: { id: "u1", name: "Ada", email: "ada@example.invalid" } } });
  }) as typeof fetch;
  try {
    const page = await filled((input) => createTenantAdminUser(ORGANIZATION_A.id, input) as Promise<never>);
    await fire(radioOf(page.container), "onChange", { currentTarget: { checked: true } });
    await fire(submitButton(page.container), "onClick");
    assert.deepEqual(calls.map((call) => call.body), [{ name: "Ada", email: "ada@example.invalid", accessScope: "ORGANIZATION" }]);
    assert.equal(calls[0]?.url.endsWith(`/platform/tenants/${ORGANIZATION_A.id}/admin-user`), true);
    await page.unmount();
  } finally { globalThis.fetch = previous; }
});

test("cada recusa do servidor vira uma frase própria, sem a mensagem técnica", async () => {
  const cases: [ApiError, string][] = [
    [new ApiError(422, "raw-7f3a", undefined, "access_scope_required"), "Marque o alcance do administrador antes de criar. Nada foi criado."],
    [new ApiError(409, "raw-7f3a", undefined, "user_email_conflict"), "Já existe um usuário com este e-mail nesta organização. Nada foi criado."],
    [new ApiError(403, "raw-7f3a"), "Seu perfil não permite criar administrador. Nada foi criado."],
    [new ApiError(400, "raw-7f3a", undefined, "inactive_tenant"), "A organização não está ativa. Reative-a para criar o administrador."],
    [new ApiError(422, "raw-7f3a", undefined, "platform_organization"), "Não foi possível criar o administrador. Nada foi criado."],
    [new ApiError(500, "raw-7f3a"), "Não foi possível confirmar se o administrador foi criado. Atualize os dados antes de tentar de novo."],
  ];
  for (const [failure, sentence] of cases) {
    const page = await filled(async () => { throw failure; });
    await fire(radioOf(page.container), "onChange", { currentTarget: { checked: true } });
    await fire(submitButton(page.container), "onClick");
    const alert = elements(page.container, (element) => element.getAttribute("role") === "alert")[0] as MiniDomElement;
    assert.equal(text(alert), sentence, failure.reason ?? String(failure.status));
    assert.ok(!text(page.container).includes("7f3a"));
    await page.unmount();
  }
});
