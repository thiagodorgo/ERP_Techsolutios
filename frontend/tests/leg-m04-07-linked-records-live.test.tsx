import assert from "node:assert/strict";
import test from "node:test";

import { all, button, calls, details, FINANCE, json, link, mount, plain, press, refuse, release, row, title, uuid, type Call } from "./helpers/finance-live";
import { pagedList } from "./helpers/paged-list";

// B-LEG-M04-07 (07e) — o financeiro da pessoa no detalhe do cadastro e o faturamento no resumo da OS concluída.
const { ClientesPage } = await import("../src/modules/registry/customers/pages/ClientesPage");
const { FornecedoresPage } = await import("../src/modules/registry/suppliers/pages/FornecedoresPage");
const { ProfissionaisPage } = await import("../src/modules/registry/operator-profiles/pages/ProfissionaisPage");
const { WorkOrdersPage } = await import("../src/modules/work-orders/pages/WorkOrdersPage");
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { createElement, Fragment } = await import("react");
const { useNavigate } = await import("react-router-dom");

const ID = uuid(501);
const base = { id: ID, name: "Pessoa Um", document: "11.222.333/0001-81", phone: "11999990000", email: null, isActive: true, createdAt: "2026-10-01T12:00:00.000Z", updatedAt: "2026-10-01T12:00:00.000Z" };
const list = (items: unknown[]) => json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
const registry = (path: string) => (call: Call) => {
  if (call.path === path) return list([base]);
  if (call.path === `${path}/${ID}`) return json(200, { data: base });
  if (call.path === "/financial-titles" && call.query.get("view")) {
    // 6 em aberto e só 1 na página: o total da tela só pode ser o do servidor. O saldo da linha é de propósito diferente
    // de valor − abatimento: a tela só pode mostrar o que o servidor mandou.
    if (call.query.get("offset") === "5") return json(200, { items: [title({ id: uuid(16), document: "NF 0006", openBalanceCents: 777 })], pagination: { limit: 5, offset: 5, total: 6 }, aggregate: { count: 6, amountCents: 999900, paidCents: 0, balanceCents: 987654 } });
    return json(200, { items: [title({ id: uuid(11), partyId: ID, amount: 100, abatementAmount: 10, openBalanceCents: 8123 })], pagination: { limit: 5, offset: 0, total: 6 }, aggregate: { count: 6, amountCents: 999900, paidCents: 0, balanceCents: 987654 } });
  }
  if (call.path === "/financial-settlements") return json(200, { items: [], aggregate: { count: 3, amountCents: 432100 }, pagination: { limit: 1, offset: 0, total: 3 } });
  return null;
};
const finance = () => calls.filter((call) => call.path.startsWith("/financial-"));

test("07e cadastros ligados exibem financeiro literal sem duplicar cálculo", async () => {
  for (const item of [
    { page: ClientesPage, path: "/customers", permissions: ["customers:read", "work_orders:read"], view: "receivable_open", settled: "received", open: "A receber em aberto", done: "Já recebido", tab: "rec", more: "Ver recebimentos", href: `/finance?aba=recebidos&pessoa=${ID}` },
    { page: FornecedoresPage, path: "/suppliers", permissions: ["suppliers:read"], view: "payable_open", settled: "paid", open: "A pagar em aberto", done: "Já pago", tab: "pag", more: "Ver pagamentos", href: `/finance?aba=pagos&pessoa=${ID}` },
  ]) {
    const { container, unmount } = await mount(item.page, { url: item.path, permissions: [...FINANCE, ...item.permissions], respond: registry(item.path) });
    assert.equal(finance().length, 0, "a lista não consulta o financeiro de cada pessoa");
    await press(row(container, ID));
    const asked = finance().map((call) => [call.path, call.query.get("view"), call.query.get("party_id")]);
    assert.deepEqual(asked, [["/financial-titles", item.view, ID], ["/financial-settlements", item.settled, ID]]);
    const text = plain(details(container)[0]);
    assert.match(text, new RegExp(`${item.open}.*R\\$ 9\\.876,54 em 6 títulos`));
    assert.match(text, new RegExp(`${item.done}.*R\\$ 4\\.321,00`));
    assert.match(text, /1–1 de 6 títulos em aberto/);
    assert.equal(link(container, "NF 0001 · R$ 81,23")?.getAttribute("href"), `/finance?aba=${item.tab}&filtro=titulo:${uuid(11)}`);
    assert.equal(link(container, item.more)?.getAttribute("href"), item.href);
    await press(all(details(container)[0], "button").find((el) => /Próxima/.test(plain(el))));
    assert.equal(finance().at(-1)?.query.get("offset"), "5", "todos os títulos da pessoa são alcançáveis");
    assert.ok(link(container, "NF 0006 · R$ 7,77"));
    assert.match(plain(details(container)[0]), /6–6 de 6 títulos em aberto/);
    await unmount();

    // Sem a lista ou sem o saldo da linha a resposta é falha, nunca "nada em aberto" nem R$ 0,00.
    for (const items of [undefined, [title({ id: uuid(11), openBalanceCents: null })]]) {
      const odd = await mount(item.page, { url: item.path, permissions: [...FINANCE, ...item.permissions], respond: (call) => (call.path === "/financial-titles" && call.query.get("view") ? json(200, { items, aggregate: { count: 0, balanceCents: 0 } }) : registry(item.path)(call)) });
      await press(row(odd.container, ID));
      assert.match(plain(details(odd.container)[0]), new RegExp(`${item.open}.*não foi possível carregar`));
      await odd.unmount();
    }

    const without = await mount(item.page, { url: item.path, permissions: item.permissions, respond: registry(item.path) });
    await press(row(without.container, ID));
    assert.equal(finance().length, 0, "sem permissão não consulta");
    assert.ok(!plain(without.container).includes(item.open));
    await without.unmount();

    const failed = await mount(item.page, { url: item.path, permissions: [...FINANCE, ...item.permissions], respond: (call) => (call.path.startsWith("/financial-") ? refuse(500, "internal") : registry(item.path)(call)) });
    await press(row(failed.container, ID));
    assert.match(plain(details(failed.container)[0]), new RegExp(`${item.open}.*não foi possível carregar`));
    assert.doesNotMatch(plain(details(failed.container)[0]), /R\$ 0,00|Nada a/);
    const before = finance().length;
    await press(button(failed.container, "Tentar de novo"));
    assert.equal(finance().length, before + 2);
    await failed.unmount();
  }
});

test("07e o detalhe da pessoa lista todos os títulos dela, em qualquer situação, página a página", async () => {
  const mine = (n: number, over: Record<string, unknown>) => title({ id: uuid(20 + n), partyId: ID, ...over });
  let everyTitle: (call: Call) => Response = (call) =>
    call.query.get("offset") === "5"
      ? json(200, { items: [mine(6, { document: "NF 0026", status: "cancelled" })], pagination: { limit: 5, offset: 5, total: 6 } })
      : json(200, { items: [mine(1, { document: "NF 0021", amount: 300, status: "paid", paidAmount: 300, installment: { launchId: uuid(77), number: 2, total: 5, label: "02/05" } }), mine(2, { document: "NF 0022" })], pagination: { limit: 5, offset: 0, total: 6 } });
  const respond = (call: Call) => (call.path === "/financial-titles" && !call.query.get("view") ? everyTitle(call) : registry("/customers")(call));
  const { container, unmount } = await mount(ClientesPage, { url: "/customers", permissions: [...FINANCE, "customers:read"], respond });
  await press(row(container, ID));
  const text = () => plain(details(container)[0]);
  await press(button(container, "Ver todos os títulos"));
  const asked = finance().at(-1)!;
  assert.deepEqual(["view", "direction", "party_id", "offset"].map((name) => asked.query.get(name)), [null, "receivable", ID, "0"]);
  assert.equal(link(container, "NF 0021 · 02/05 · R$ 300,00 · Pago")?.getAttribute("href"), `/finance?aba=rec&filtro=titulo:${uuid(21)}`);
  assert.match(text(), /1–2 de 6 títulos/);
  assert.match(text(), /R\$ 9\.876,54 em 6 títulos/, "o total em aberto continua o do servidor");
  await press(all(details(container)[0], "button").find((el) => /Próxima/.test(plain(el))));
  assert.match(text(), /NF 0026.*Cancelado/);
  await press(button(container, "Ver só os em aberto"));
  assert.ok(link(container, "NF 0001 · R$ 81,23"), "volta à primeira página dos em aberto");

  // Servidor que não filtrou pela pessoa: título alheio nunca aparece como dela.
  everyTitle = () => json(200, { items: [mine(3, { partyId: uuid(502), document: "ALHEIO" })], pagination: { limit: 5, offset: 0, total: 1 } });
  await press(button(container, "Ver todos os títulos"));
  assert.match(text(), /Todos os títulos.*não foi possível carregar/);
  assert.doesNotMatch(text(), /ALHEIO/);
  everyTitle = () => json(200, { items: [], pagination: { limit: 5, offset: 0, total: 0 } });
  await press(button(container, "Tentar de novo"));
  assert.match(text(), /Nenhum título lançado/);
  await unmount();
});

test("07e do cliente se chega às OS e aos recebimentos dele, e o filtro sai com um clique", async () => {
  const screen = await mount(ClientesPage, { url: "/customers", permissions: ["customers:read", "work_orders:read"], respond: registry("/customers") });
  await press(row(screen.container, ID));
  assert.equal(link(screen.container, "Ver as OS")?.getAttribute("href"), `/work-orders?cliente=${ID}`);
  await screen.unmount();
  for (const appearance of ["A", "B", "C"] as const) {
    const orders = await mount(WorkOrdersPage, { url: `/work-orders?cliente=${ID}`, permissions: ["work_orders:read"], appearance, screen: "ordens-de-servico", modules: ["work_orders"], respond: (call) => (call.path === "/work-orders" ? list([order()]) : null) });
    const full = () => calls.filter((call) => call.path === "/work-orders" && call.query.get("yard") === null).at(-1);
    assert.equal(full()?.query.get("customer_id"), ID, `aparência ${appearance}`);
    assert.match(plain(orders.container), /Filtro: Cliente: Pessoa Um/);
    await press(button(orders.container, "Limpar filtro") ?? button(orders.container, /^Limpar filtro$/));
    assert.equal(full()?.query.get("customer_id"), null);
    await orders.unmount();
  }

  const lists = () => calls.filter((call) => call.path === "/financial-settlements" && call.query.get("limit") !== "1");
  const received = await mount(FinanceiroPage, { url: `/finance?aba=recebidos&pessoa=${ID}`, respond: registry("/customers") });
  assert.equal(lists().at(-1)?.query.get("party_id"), ID);
  await press(button(received.container, /Limpar o cliente/));
  assert.equal(lists().at(-1)?.query.get("party_id"), null);
  await received.unmount();
  const odd = await mount(FinanceiroPage, { url: "/finance?aba=recebidos&pessoa=x", respond: registry("/customers") });
  assert.equal(lists().at(-1)?.query.get("party_id"), null);
  await odd.unmount();
});

test("07e do profissional se chega ao extrato dele, só com as permissões da rota", async () => {
  const respond = (call: Call) => (call.path === "/operator-profiles" ? list([{ ...base, userId: uuid(601), fullName: "Profissional Um", hasCnh: false, trackingConsent: false }]) : null);
  const full = ["operator_profiles:read", "professional_statements:read", "screen:fleet.statementDetail"];
  for (const permissions of [full, full.slice(0, 2), ["operator_profiles:read"]]) {
    const { container, unmount } = await mount(ProfissionaisPage, { url: "/professionals", permissions, respond });
    await press(row(container, ID));
    assert.equal(link(container, "Ver extrato financeiro")?.getAttribute("href"), permissions === full ? `/fleet/statement/${ID}` : undefined);
    await unmount();
  }
});

const order = (over: Record<string, unknown> = {}) => ({ id: ID, code: "OS-000901", title: "Remoção", customerName: "Pessoa Um", status: "completed", priority: "high", serviceCity: "São Paulo", serviceState: "SP", scheduledFor: null, completedAt: "2026-12-20T12:00:00.000Z", createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-20T12:00:00.000Z", ...over });
const charge = (n: number, invoiced: boolean, totalAmount = 50) => ({ id: uuid(n), workOrderId: ID, tariffId: null, priceTableId: null, description: "Guincho", quantity: 1, unitAmount: totalAmount, totalAmount, currency: "BRL", source: "manual", notes: null, invoiced, invoicedAt: invoiced ? "2026-12-21T12:00:00.000Z" : null, titleId: null, createdAt: "2026-12-20T12:00:00.000Z", updatedAt: "2026-12-20T12:00:00.000Z" });

test("07e o bloco Concluídas sem faturar mostra a contagem e o valor do servidor e filtra a lista nele", async () => {
  const permissions = ["work_orders:read", "work_order_financials:read"];
  const totals = { count: 7, byCurrency: [{ currency: "BRL", amount: 1234.5 }] };
  let pending: (call: Call) => Response = (call) => json(200, { ...pagedList(call.query, Array.from({ length: 7 }, (_, index) => order({ id: uuid(700 + index), code: index ? `OS-SEMFAT-${index}` : "OS-SEMFAT" }))), billingTotals: totals });
  const respond = (call: Call) => (call.path !== "/work-orders" ? null : call.query.get("billing_status") ? pending(call) : list([order({ code: "OS-TODAS" })]));
  const asked = () => calls.filter((call) => call.path === "/work-orders" && call.query.get("billing_status") === "not_invoiced");
  const block = (container: Parameters<typeof plain>[0]) => button(container, /^Concluídas sem faturar/);
  for (const appearance of ["A", "B", "C"] as const) {
    const { container, unmount } = await mount(WorkOrdersPage, { url: "/work-orders", permissions, appearance, screen: "ordens-de-servico", modules: ["work_orders"], respond });
    assert.match(plain(block(container)!), /7.*R\$ 1\.234,50 a faturar/, `aparência ${appearance}`);
    assert.match(plain(container), /OS-TODAS/);
    await press(block(container));
    assert.equal(block(container)?.getAttribute("aria-pressed"), "true");
    assert.ok(asked().some((call) => call.query.get("limit") !== "1"), "a lista é relida no recorte do servidor");
    assert.match(plain(container), /OS-SEMFAT/);
    assert.doesNotMatch(plain(container), /OS-TODAS/);
    await press(block(container));
    assert.match(plain(container), /OS-TODAS/);
    await unmount();
  }

  // Servidor que ignorou o recorte: nunca se mostra a lista inteira como "sem faturar", nem zero.
  pending = () => list([order({ code: "OS-TODAS" })]);
  const ignored = await mount(WorkOrdersPage, { url: "/work-orders?alvo=sem-faturar", permissions, respond });
  assert.doesNotMatch(plain(ignored.container), /OS-TODAS/);
  assert.match(plain(ignored.container), /A resposta não trouxe a lista de ordens de serviço/);
  await ignored.unmount();
  const uncounted = await mount(WorkOrdersPage, { url: "/work-orders", permissions, respond });
  assert.match(plain(block(uncounted.container)!), /—.*não foi possível contar/);
  await uncounted.unmount();

  // Quem não lê o financeiro da OS não pede o recorte, nem pelo endereço.
  const blind = await mount(WorkOrdersPage, { url: "/work-orders?alvo=sem-faturar", permissions: ["work_orders:read"], respond });
  assert.equal(asked().length, 0);
  assert.equal(block(blind.container), undefined);
  assert.match(plain(blind.container), /OS-TODAS/);
  await blind.unmount();
});

test("07e OS concluída sem faturar abre o destino financeiro", async () => {
  const permissions = ["work_orders:read", "work_order_financials:read"];
  const respond = (items: unknown[] | null, status = "completed") => (call: Call) => {
    if (call.path === "/work-orders") return list([order({ status })]);
    if (call.path === `/work-orders/${ID}/financial-items`) return items ? json(200, { items, totalAmount: 100, currency: "BRL" }) : refuse(500, "internal");
    return null;
  };
  const asked = () => calls.filter((call) => call.path.endsWith("/financial-items")).length;
  for (const appearance of ["A", "B", "C"] as const) {
    const { container, unmount } = await mount(WorkOrdersPage, { url: "/work-orders?aba=concluidas", permissions, appearance, screen: "ordens-de-servico", modules: ["work_orders"], respond: respond([charge(1, false), charge(2, false)]) });
    assert.equal(asked(), 0, "a lista não consulta os valores de cada OS");
    await press(row(container, ID));
    assert.equal(asked(), 1);
    assert.match(plain(container), /Faturamento.*Sem faturar/, `aparência ${appearance}`);
    assert.ok(button(container, /Abrir o financeiro da OS OS-000901/));
    await unmount();
  }
  for (const [items, text] of [
    [[charge(1, true), charge(2, false)], /Faturada em parte: falta 1 item/],
    [[charge(1, true)], /Faturamento: FaturadaAbrir/],
    [[charge(1, false, 0)], /Sem valor a faturar/],
    [[], /Sem valores lançados/],
    [null, /Faturamento: não foi possível carregar/],
  ] as const) {
    const { container, unmount } = await mount(WorkOrdersPage, { url: "/work-orders", permissions, respond: respond(items as unknown[] | null) });
    await press(row(container, ID));
    assert.match(plain(container), text);
    await unmount();
  }
  for (const [perms, status] of [[["work_orders:read"], "completed"], [permissions, "in_progress"]] as const) {
    const { container, unmount } = await mount(WorkOrdersPage, { url: "/work-orders", permissions: perms, respond: respond([charge(1, false)], status) });
    await press(row(container, ID));
    assert.equal(asked(), 0);
    assert.equal(button(container, /Abrir o financeiro/), undefined);
    await unmount();
  }
});

test("07e a releitura que falha mantém os números e avisa que estão desatualizados", async () => {
  let down: readonly string[] = ["/financial-settlements"];
  const { container, unmount } = await mount(ClientesPage, { url: "/customers", permissions: [...FINANCE, "customers:read"], respond: (call) => (down.includes(call.path) ? refuse(500, "internal") : registry("/customers")(call)) });
  await press(row(container, ID));
  const text = () => plain(details(container)[0]);
  assert.match(text(), /R\$ 9\.876,54 em 6 títulos/);
  assert.doesNotMatch(text(), /Dados desatualizados/);
  down = ["/financial-settlements", "/financial-titles"];
  await press(button(container, "Tentar de novo"));
  assert.match(text(), /Dados desatualizados — última atualização às/);
  assert.match(text(), /R\$ 9\.876,54 em 6 títulos/);
  down = [];
  await press(button(container, "Tentar de novo"));
  assert.doesNotMatch(text(), /Dados desatualizados/);
  await unmount();
});

test("07e trocar de cliente nas OS: o filtro nunca mostra o nome do cliente anterior", async () => {
  const OTHER = uuid(502);
  let deliver: (response: Response) => void = () => undefined;
  const respond = (call: Call) => {
    if (call.path !== "/work-orders") return null;
    if (call.query.get("customer_id") !== OTHER) return list([order()]);
    if (call.query.get("yard") !== null) return list([]);
    return new Promise<Response>((resolve) => { deliver = resolve; });
  };
  function Screen() {
    const navigate = useNavigate();
    return createElement(Fragment, null, createElement("button", { onClick: () => navigate(`/work-orders?cliente=${OTHER}`) }, "outro cliente"), createElement(WorkOrdersPage));
  }
  for (const answer of [() => list([order({ id: uuid(601), customerName: "Pessoa Dois" })]), () => refuse(500, "internal"), () => list([])]) {
    const { container, unmount } = await mount(Screen, { url: `/work-orders?cliente=${ID}`, permissions: ["work_orders:read"], modules: ["work_orders"], respond });
    assert.match(plain(container), /Filtro: Cliente: Pessoa Um/);
    await press(button(container, "outro cliente"));
    assert.match(plain(container), /Filtro: Cliente: o escolhido no cadastro/, "enquanto a resposta não chega");
    const response = answer();
    const expected = response.status === 200 && (await response.clone().json()).items.length > 0 ? /Filtro: Cliente: Pessoa Dois/ : /Filtro: Cliente: o escolhido no cadastro/;
    await release(() => deliver(response));
    assert.match(plain(container), expected);
    await unmount();
  }
});
