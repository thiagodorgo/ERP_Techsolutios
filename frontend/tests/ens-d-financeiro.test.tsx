import assert from "node:assert/strict";
import test from "node:test";

import { ACCOUNTS, FINANCE, SUMMARY, TITLES, all, button, calls, dialog, dom, field, json, link, mount, plain, press, refuse, release, row, settle, submit, title, type, uuid, type Respond } from "./helpers/finance-live";

// Ensaio de 02/01: o que a tela do Financeiro lia ou dizia errado.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { financeErrorMessage } = await import("../src/modules/finance/entries/finance-errors");
const { ApiError } = await import("../src/services/api/client");

const body = () => dom.doc.body;
const shown = () => plain(body());
const open = (url: string, respond?: Respond, permissions: readonly string[] = FINANCE) => mount(FinanceiroPage, { url, respond, permissions });
const aggregate = (items: unknown[]) => json(200, { data: { groupBy: "none", currency: "BRL", timezone: "America/Sao_Paulo", items } });

async function openPayment(direction: "receivable" | "payable") {
  const id = direction === "payable" ? uuid(3) : uuid(1);
  await press(row(body(), id));
  await press(all(body(), "button").find((el) => plain(el).trim() === (direction === "payable" ? "Registrar pagamento" : "Registrar recebimento")));
  assert.ok(dialog(body()), "a janela da baixa abriu");
}

test("D2: quem lança conta a pagar escolhe o pátio, mesmo sem a tela de Pátios", async () => {
  const view = await open("/finance", (call) => call.path === "/yards" ? json(200, { items: [{ id: uuid(40), name: "Pátio Central", active: true }], pagination: { limit: 100, offset: 0, total: 1 } }) : null);
  try {
    await press(all(body(), "button").find((el) => plain(el).includes("Nova conta a pagar")));
    assert.match(plain(field(body(), "patio")!), /Pátio Central/);
  } finally { await view.unmount(); }
});

test("D2: quem lança conta a pagar escolhe o fornecedor pelo nome, sem poder cadastrar nem ver a ficha", async () => {
  const view = await open("/finance", (call) => call.path === "/suppliers" ? json(200, { items: [{ id: uuid(41), name: "Oficina Fictícia", isActive: true }], pagination: { limit: 100, offset: 0, total: 1 } }) : null);
  try {
    await press(all(body(), "button").find((el) => plain(el).includes("Nova conta a pagar")));
    assert.match(plain(field(body(), "fornecedor")!), /Oficina Fictícia/);
    assert.equal(all(body(), "button").some((el) => plain(el).includes("Cadastrar fornecedor")), false);
  } finally { await view.unmount(); }
});

test("D3: conta do banco que não atende o pátio do título tem frase própria", () => {
  assert.equal(
    financeErrorMessage(new ApiError(422, "recusado", "VALIDATION", "account_not_linked_to_yard")),
    "Esta conta do banco não atende o pátio deste título. Escolha outra conta ou peça ao gestor para ligar a conta ao pátio.",
  );
});

test("D4: contagem recebida e vazia é zero; falha continua Indisponível", async () => {
  const empty = await open("/finance", (call) => call.path === "/financial-entries/aggregate" ? aggregate([]) : null);
  try {
    const card = button(body(), /^A conciliar:/)!;
    assert.match(plain(card), /0/);
    assert.match(plain(card), /R\$ 0,00 a entrar · R\$ 0,00 a sair/);
    assert.doesNotMatch(plain(card), /Indisponível|não está disponível/);
  } finally { await empty.unmount(); }
  const broken = await open("/finance", (call) => call.path === "/financial-entries/aggregate" ? refuse(503, "unavailable") : null);
  try {
    assert.match(plain(button(body(), /^A conciliar:/)!), /Indisponível/);
  } finally { await broken.unmount(); }
});

test("D5: sem histórico, a baixa diz onde cadastrar e dá o link a quem pode", async () => {
  const none: Respond = (call) => call.path === "/financial-categories" ? json(200, { data: { items: [], pagination: { limit: 100, offset: 0, total: 0 } } }) : null;
  const allowed = await open("/finance", none, [...FINANCE, "cost_centers:read", "origin_categories:read", "screen:registry.financialClassifications"]);
  try {
    await openPayment("receivable");
    assert.match(shown(), /Nenhum histórico cadastrado\. Cadastre em Classificações do financeiro\./);
    assert.equal(link(dialog(body())!, "Classificações do financeiro")?.getAttribute("href"), "/cadastros/classificacoes-financeiras");
  } finally { await allowed.unmount(); }
});

test("D6: a ajuda do valor fala em receber no recebimento e em pagar no pagamento", async () => {
  for (const [url, direction, yes, no] of [
    ["/finance", "receivable", /Para receber só uma parte/, /Para pagar só uma parte/],
    ["/finance?aba=pag", "payable", /Para pagar só uma parte/, /Para receber só uma parte/],
  ] as const) {
    const view = await open(url);
    try {
      await openPayment(direction);
      assert.match(shown(), yes);
      assert.doesNotMatch(shown(), no);
    } finally { await view.unmount(); }
  }
});

async function fillPayable() {
  await press(all(body(), "button").find((el) => plain(el).includes("Nova conta a pagar")));
  await type(field(body(), "quem-recebe"), "Fornecedor fictício");
  await type(field(body(), "valor"), "320,00");
  await type(field(body(), "conta"), ACCOUNTS[0]!.id);
  await type(field(body(), "vencimento"), "2030-01-10");
  await submit(all(body(), "form").find((el) => el.getAttribute("aria-label") === "Nova conta a pagar"));
}
const selectedTab = () => plain(all(body(), "button").find((el) => el.getAttribute("role") === "tab" && el.getAttribute("aria-selected") === "true")!);

test("D7: conta a pagar lançada abre a aba A pagar e mostra o aviso; envio incerto não troca de aba", async () => {
  const saved = await open("/finance", (call) => call.method === "POST" && call.path === "/financial-titles" ? json(201, { data: title({ id: uuid(9), direction: "payable" }) }) : null);
  try {
    assert.match(selectedTab(), /A receber/);
    await fillPayable();
    assert.equal(dialog(body()), undefined, "a janela fechou");
    assert.match(selectedTab(), /A pagar/);
    assert.match(shown(), /Conta a pagar lançada/);
  } finally { await saved.unmount(); }
  const uncertain = await open("/finance", (call) => call.method === "POST" && call.path === "/financial-titles" ? refuse(503, "unavailable") : null);
  try {
    await fillPayable();
    assert.match(selectedTab(), /A receber/);
    assert.doesNotMatch(shown(), /Conta a pagar lançada/);
    assert.match(shown(), /Não deu para confirmar/);
  } finally { await uncertain.unmount(); }
});

test("D8: cada parcela diz o seu número na linha", async () => {
  const parcels = [1, 2, 3].map((number) => title({ id: uuid(50 + number), direction: "payable", document: "NF 900", installment: { launchId: uuid(77), number, total: 3, label: `${number}/3` } }));
  const view = await open("/finance?aba=pag", (call) => call.path === "/financial-titles" && call.query.get("direction") === "payable" ? json(200, { items: parcels, pagination: { limit: 100, offset: 0, total: 3 } }) : null);
  try {
    for (const number of [1, 2, 3]) assert.match(plain(row(body(), uuid(50 + number))!), new RegExp(`NF 900 · ${number}/3`));
  } finally { await view.unmount(); }
});

test("D9: enquanto as contas carregam, a baixa diz isso e não deixa salvar", async () => {
  let free: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { free = resolve; });
  const view = await open("/finance", async (call) => {
    if (call.path === "/financial-accounts") await gate;
    return null;
  });
  const save = () => all(dialog(body())!, "button").find((el) => plain(el).trim() === "Registrar recebimento")!;
  try {
    await openPayment("receivable");
    assert.match(shown(), /Carregando contas…/);
    assert.doesNotMatch(shown(), /Nenhuma conta ativa/);
    assert.equal(save().hasAttribute("disabled"), true);
    await release(free);
    await settle();
    assert.doesNotMatch(shown(), /Carregando contas…/);
    assert.equal(save().hasAttribute("disabled"), false);
  } finally { free(); await view.unmount(); }
});
