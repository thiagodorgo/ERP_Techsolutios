import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const { doc } = dom;
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ProcessPeopleCard } = await import("../src/modules/patios/processes/components/ProcessPeopleCard");
const settle = async () => { for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

test("D11: comprador sem contato recebe orientação; ao informar telefone o aviso some e pode salvar", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: [] });
  const host = doc.body.appendChild(doc.createElement("div"));
  const root = createRoot(host as unknown as Element);
  try {
    await React.act(async () => root.render(<ProcessPeopleCard processId="process-1" context={{ tenantId: "org-1" }} canUpdate onChanged={() => {}} />));
    await React.act(async () => elements(host, (el) => el.localName === "button" && text(el).includes("Registrar pessoa"))[0]!.click());
    const change = async (tag: string, label: string, value: string) => {
      const field = elements(host, (el) => el.localName === tag && el.parentNode?.textContent.startsWith(label) === true)[0]!;
      assert.ok(field, label);
      await React.act(async () => (propsOf(field).onChange as (event: unknown) => void)({ target: { value } }));
    };
    await change("select", "Papel", "BUYER");
    await change("input", "Nome", "Comprador Sintético");
    await change("input", "Documento", "12345678911");
    const save = () => elements(host, (el) => el.localName === "button" && text(el) === "Salvar pessoa")[0]!;
    assert.equal(propsOf(save()).disabled, true);
    assert.match(text(host), /Informe um telefone ou um e-mail para salvar a pessoa/);
    await change("input", "Telefone", "11987654321");
    assert.doesNotMatch(text(host), /Informe um telefone ou um e-mail para salvar a pessoa/);
    assert.equal(propsOf(save()).disabled, false);
  } finally {
    await React.act(async () => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("T-06: o cartão real mostra o papel e o retrato mascarado recebido do servidor", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const body = url.endsWith("/parties/insights")
      ? { data: [{ partyId: "party-1", erpCount: 2, historicalCount: null, avgRoleDelayHours: 3 }] }
      : { data: [{ id: "role-1", processId: "process-1", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", source: "MANUAL", effectiveAt: "2026-12-01T12:00:00.000Z", endedAt: null, snapshot: { displayName: "T. S.", document: "***123", contacts: [] }, party: { displayName: "Nome de cadastro", document: "12345678901" }, recordedByName: "Operador" }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const rootElement = doc.createElement("div");
  doc.body.appendChild(rootElement);
  const root = createRoot(rootElement as unknown as Element);
  await React.act(async () => {
    root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1", permissions: ["impound:read"] }, canUpdate: false, onChanged: () => undefined }));
  });
  await settle();
  assert.match(text(rootElement), /Proprietário/);
  assert.match(text(rootElement), /T\. S\./);
  assert.match(text(rootElement), /\*\*\*123/);
  assert.doesNotMatch(text(rootElement), /12345678901|Nome de cadastro/);
  assert.equal(elements(rootElement, (element) => element.localName === "button").some((button) => text(button).includes("Registrar pessoa")), false);
  assert.equal(calls.some((url) => url.includes("/impound-processes/process-1/parties")), true);
  assert.equal(calls.some((url) => /12345678901|Nome%20de%20cadastro|T\.\s*S\./.test(url)), false, "dados pessoais não entram na URL");
  await React.act(async () => root.unmount());
});

test("T-06: 403 oculta a ação de cadastro e não revela dados do papel", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "FORBIDDEN" } }), { status: 403, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1" }, canUpdate: false, onChanged: () => undefined })));
  await settle();
  assert.match(text(host), /Acesso não permitido/);
  assert.doesNotMatch(text(host), /Registrar pessoa|T\. S\./);
  await React.act(async () => root.unmount());
});

test("T-06: registrar pessoa usa a rota real e o papel novo só aparece após a resposta", async () => {
  let registered: Record<string, unknown> | null = null;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    calls.push(path);
    if (init?.method === "POST") registered = JSON.parse(String(init.body)) as Record<string, unknown>;
    const data = path.endsWith("/insights") ? [] : registered ? [{ id: "role-new", partyId: "party-new", role: "OWNER", roleLabel: "Proprietário", endedAt: null, effectiveAt: "2026-12-01T12:00:00.000Z", snapshot: { displayName: "Pessoa Nova", document: "***111" }, party: { displayName: "Pessoa Nova" } }] : [];
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1" }, canUpdate: true, onChanged: () => undefined })));
  await settle();
  assert.match(text(host), /Nenhuma pessoa registrada/);
  const open = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Registrar pessoa"));
  assert.ok(open);
  await React.act(async () => open.click());
  const inputs = elements(host, (element) => element.localName === "input");
  const name = inputs.find((element) => element.parentNode?.textContent.includes("Nome"));
  const document = inputs.find((element) => element.parentNode?.textContent.includes("Documento"));
  assert.ok(name);
  assert.ok(document);
  await React.act(async () => { (propsOf(name).onChange as (event: unknown) => void)({ target: { value: "Pessoa Nova" } }); });
  await React.act(async () => { (propsOf(document).onChange as (event: unknown) => void)({ target: { value: "12345678911" } }); });
  const save = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Salvar pessoa"));
  assert.ok(save);
  await React.act(async () => save.click());
  await settle();
  assert.equal(registered?.role, "OWNER");
  assert.equal(registered?.display_name, "Pessoa Nova");
  assert.equal(calls.some((url) => url.endsWith("/impound-processes/process-1/parties")), true);
  assert.match(text(host), /Pessoa Nova/);
  await React.act(async () => root.unmount());
});

test("T-06: no dossiê real, perfil sem impound:update não recebe a ação de pessoas", async () => {
  const { MemoryRouter, Route, Routes } = await import("react-router-dom");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
  const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
  const { mockSession } = await import("../src/mocks/auth/context");
  const permissions = ["impound:read"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Operador Logistico"], permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização", tenantStatus: "active", branchId: "branch-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["patios"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    const data = path.endsWith("/impound-processes/process-1")
      ? { id: "process-1", vehiclePlate: "ABC1D23", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", enteredAt: "2026-12-01T12:00:00.000Z", originAuthority: "Autoridade", createdAt: "2026-12-01T12:00:00.000Z" }
      : [];
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  const h = React.createElement;
  await React.act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/processos/process-1"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) }))))))));
  await settle();
  const { abrirTodas } = await import("./helpers/abrir-todas");
  if (await abrirTodas(host, React.act)) await settle();
  assert.match(text(host), /Pessoas do processo/);
  assert.equal(elements(host, (element) => element.localName === "button").some((element) => text(element).includes("Registrar pessoa")), false, elements(host, (element) => element.localName === "button").map(text).filter((label) => label.includes("Registrar pessoa")).join("|"));
  await React.act(async () => root.unmount());
});

test("T-06: erro inicial oferece retry e falha posterior preserva dado com aviso", async () => {
  let fail = true;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (fail) return new Response(JSON.stringify({ error: { code: "TEMPORARY" } }), { status: 500, headers: { "Content-Type": "application/json" } });
    const data = String(input).endsWith("/insights") ? [] : [{ id: "role-1", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", source: "operator", effectiveAt: "2026-12-01T12:00:00.000Z", endedAt: null, snapshot: { displayName: "T. S.", document: "***123" }, party: { displayName: "T. S." } }];
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  const props = { processId: "process-1", context: { tenantId: "org-1" }, canUpdate: false, onChanged: () => undefined };
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, props)));
  await settle();
  assert.match(text(host), /Não foi possível carregar/);
  const retry = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Tentar novamente"));
  assert.ok(retry);
  fail = false;
  await React.act(async () => retry.click());
  await settle();
  assert.match(text(host), /T\. S\./);
  fail = true;
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { ...props, context: { tenantId: "org-1", token: "renewed" } })));
  await settle();
  assert.match(text(host), /Dados desatualizados/);
  assert.match(text(host), /T\. S\./);
  await React.act(async () => root.unmount());
});

test("T-06: corrigir endereço cria contato novo sem mudar o retrato do papel", async () => {
  let patchBody: Record<string, unknown> | null = null;
  let patchPath = "";
  let currentStreet = "Rua Atual";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      patchPath = String(input);
      patchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      currentStreet = "Rua Corrigida";
      return new Response(JSON.stringify({ data: { id: "party-1" } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const data = String(input).endsWith("/insights") ? [] : [{ id: "role-1", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", source: "operator", effectiveAt: "2026-12-01T12:00:00.000Z", endedAt: null, snapshot: { displayName: "T. S.", document: "***123", contacts: [{ kind: "ADDRESS", street: "Rua do Retrato", city: "Cidade", state: "SP" }] }, party: { displayName: "T. S.", contacts: [{ kind: "ADDRESS", street: currentStreet, city: "Cidade", state: "SP", isCurrent: true }] } }];
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1", permissions: ["parties:read", "parties:update", "impound:update"] }, canUpdate: true, onChanged: () => undefined })));
  await settle();
  const row = elements(host, (element) => element.localName === "button").find((element) => element.getAttribute("title")?.includes("Proprietário · T. S."));
  assert.ok(row);
  await React.act(async () => row.click());
  assert.equal(elements(host, (element) => element.localName === "button").some((element) => text(element).includes("Corrigir endereço")), false, "parties:update não substitui parties:update_address");
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1", permissions: ["parties:read", "parties:update_address", "impound:update"] }, canUpdate: true, onChanged: () => undefined })));
  await settle();
  const correct = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Corrigir endereço"));
  assert.ok(correct, "ação deve abrir a correção sem tocar no retrato");
  await React.act(async () => correct.click());
  const street = elements(host, (element) => element.localName === "input").find((element) => element.parentNode?.textContent.includes("Logradouro"));
  assert.ok(street);
  await React.act(async () => { (propsOf(street).onChange as (event: unknown) => void)({ target: { value: "Rua Corrigida" } }); });
  const save = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Salvar endereço"));
  assert.ok(save);
  await React.act(async () => save.click());
  await settle();
  assert.ok(patchBody);
  assert.match(patchPath, /\/parties\/party-1\/address$/);
  assert.equal(patchBody.street, "Rua Corrigida");
  assert.equal(patchBody.city, "Cidade");
  assert.equal(patchBody.state, "SP");
  assert.equal("contacts" in patchBody, false);
  assert.match(text(host), /Rua do Retrato/);
  assert.match(text(host), /Rua Corrigida/);
  await React.act(async () => root.unmount());
});

test("T-10: as três aparências organizam os mesmos papéis sem trocar o shell", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify({ data: String(input).endsWith("/insights") ? [] : [{ id: "role-1", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", endedAt: null, effectiveAt: "2026-12-01T12:00:00.000Z", snapshot: { displayName: "T. S.", document: "***123" }, party: { displayName: "T. S." } }] }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  const base = { processId: "process-1", context: { tenantId: "org-1" }, canUpdate: false, onChanged: () => undefined };
  for (const appearance of ["A", "B", "C"] as const) {
    await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { ...base, appearance })));
    await settle();
    assert.ok(elements(host, (element) => element.getAttribute("data-people-appearance") === appearance).length > 0, appearance);
    assert.match(text(host), /Proprietário|T\. S\./);
    if (appearance === "B") assert.match(text(host), /Papéis ativos.*Pendências.*Fora do normal.*Encerrados/);
    if (appearance === "C") assert.match(text(host), /Prontidão.*Para notificar/);
  }
  await React.act(async () => root.unmount());
});

test("T-06: papel ativo não pode ser escolhido outra vez e o papel faltante abre o cadastro", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify({ data: String(input).endsWith("/insights") ? [] : [{ id: "role-owner", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", endedAt: null, effectiveAt: "2026-12-01T12:00:00.000Z", snapshot: { displayName: "T. S.", document: "***123" }, party: {} }] }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div"); doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1" }, canUpdate: true, onChanged: () => undefined })));
  await settle();
  const registerBuyer = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Registrar comprador"));
  assert.ok(registerBuyer);
  await React.act(async () => registerBuyer.click());
  const role = elements(host, (element) => element.localName === "select").find((element) => element.parentNode?.textContent.includes("Papel"));
  assert.ok(role);
  assert.equal(propsOf(role).value, "BUYER");
  const owner = elements(role, (element) => element.localName === "option").find((element) => propsOf(element).value === "OWNER");
  assert.ok(owner);
  assert.equal(propsOf(owner).disabled, true);
  await React.act(async () => root.unmount());
});

test("T-20A: busca de pessoa envia o termo somente no corpo do POST", async () => {
  const marker = "Pessoa Busca Segura 80471";
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(JSON.stringify({ data: { rows: [], total: 0, page: 1, pageSize: 25 } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const service = await import("../src/modules/patios/processes/processes.service");

  await service.searchPartyRegistry({ tenantId: "org-1" }, marker);

  assert.match(requestUrl, /\/parties\/registry\/search$/);
  assert.doesNotMatch(requestUrl, /Pessoa|80471|search=/);
  assert.equal(requestInit?.method, "POST");
  assert.deepEqual(JSON.parse(String(requestInit?.body)), { search: marker, page: 1, page_size: 25 });
});

test("T-21B: busca do cadastro fica oculta sem parties:read", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify({ data: String(input).endsWith("/insights") ? [] : [] }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div"); doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1", permissions: ["impound:update"] }, canUpdate: true, onChanged: () => undefined })));
  await settle();
  const open = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Registrar pessoa"));
  assert.ok(open);
  await React.act(async () => open.click());
  assert.doesNotMatch(text(host), /Buscar pessoa existente|Pesquisar cadastro/);
  await React.act(async () => root.unmount());
});

test("T-24: busca segura vincula a pessoa escolhida apenas por party_id", async () => {
  let registered: Record<string, unknown> | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.endsWith("/parties/registry/search")) {
      return new Response(JSON.stringify({ data: { rows: [{ party: { id: "party-existing", displayName: "T. S.", document: "***123" }, processCount: 1, activeProcessCount: 1 }], total: 1, page: 1, pageSize: 25 } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (init?.method === "POST" && path.endsWith("/impound-processes/process-1/parties")) registered = JSON.parse(String(init.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ data: path.endsWith("/insights") ? [] : [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const host = doc.createElement("div"); doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1", permissions: ["impound:update", "parties:read"] }, canUpdate: true, onChanged: () => undefined })));
  await settle();
  const open = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Registrar pessoa"));
  assert.ok(open);
  await React.act(async () => open.click());
  const search = elements(host, (element) => element.localName === "input").find((element) => element.parentNode?.textContent.includes("Buscar pessoa existente"));
  assert.ok(search);
  await React.act(async () => { (propsOf(search).onChange as (event: unknown) => void)({ target: { value: "Pessoa Existente" } }); });
  const searchButton = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Pesquisar cadastro"));
  assert.ok(searchButton);
  await React.act(async () => searchButton.click());
  await settle();
  const choose = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Selecionar T. S."));
  assert.ok(choose);
  await React.act(async () => choose.click());
  const link = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Vincular pessoa"));
  assert.ok(link);
  await React.act(async () => link.click());
  await settle();
  const { client_action_id: actionId, ...sent } = (registered ?? {}) as Record<string, unknown>;
  assert.match(String(actionId), /^[A-Za-z0-9_-]{1,128}$/);
  assert.deepEqual(sent, { role: "OWNER", party_id: "party-existing" });
  assert.equal("display_name" in (registered ?? {}), false);
  assert.equal("document" in (registered ?? {}), false);
  await React.act(async () => root.unmount());
});
