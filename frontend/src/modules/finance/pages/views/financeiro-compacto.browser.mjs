import assert from "node:assert/strict";

export const financePath = "/finance";
export const financePermissions = [
  "financial_entries:read", "financial_accounts:read", "financial_titles:read",
  "financial_receivables:read", "financial_payables:read",
  "screen:finance.statement", "screen:finance.reconciliation", "screen:finance.dashboard",
];

const amountsDue = {
  openAmount: 14704.5, openCount: 5, overdueAmount: 4280, overdueCount: 2, inDisputeCount: 0,
};
const summary = {
  receivable: amountsDue,
  payable: { ...amountsDue, openAmount: 3267, openCount: 4, overdueAmount: 380, overdueCount: 1 },
  settledThisMonth: { competencia: "2026-12", inflow: 14214.6, outflow: 6460.17 },
  cash: { totalBalance: 14358.43, accountCount: 2, currency: "BRL" },
  cheques: { pendingReceivedCount: 2, pendingReceivedAmount: 550, pendingIssuedCount: 0, pendingIssuedAmount: 0, linkedPendingCount: 1, linkedPendingAmount: 180 },
  cashFlow: [8700, 9400, 11300, 10800, 10400, 14214.6].map((inflow, index) => ({
    competencia: `2026-${String(index + 7).padStart(2, "0")}`, inflow, outflow: [5400, 6700, 6600, 6475, 5680, 6460.17][index],
  })),
  recentTitles: [],
  settledByPaymentMethod: [
    { paymentMethod: "pix", inflow: 8620, outflow: 650, net: 7970, entryCount: 11 },
    { paymentMethod: "cash", inflow: 5200, outflow: 2300, net: 2900, entryCount: 6 },
    { paymentMethod: "bank_transfer", inflow: 3710, outflow: 1530, net: 2180, entryCount: 3 },
  ],
};
const accounts = [
  { id: "conta-1", name: "Conta de movimento", kind: "bank", currency: "BRL", active: true },
  { id: "conta-2", name: "Caixa de atendimento", kind: "cash", currency: "BRL", active: true },
];
const titles = ["Oficina Horizonte", "Transporte Estrela", "Autopeças Central", "Logística Serra", "Comercial Pinheiros"].map((partyName, index) => ({
  id: `titulo-${index}`, partyName, partyType: "customer", amount: [640, 685.5, 913, 2100.75, 11054.6][index],
  document: `FAT-${110 + index}`, dueDate: `2026-12-${28 + index % 3}`, description: "Atendimento e transporte",
  direction: "receivable", status: "open", active: true, overdue: index < 2, paidAmount: 0, openBalanceCents: [64000, 68550, 91300, 210075, 1105460][index],
}));

export function financeFixture(path, url) {
  if (path === "/financial-summary") return summary;
  if (path === "/financial-accounts") return { items: accounts, pagination: { total: accounts.length, limit: 100, offset: 0 } };
  if (path === "/financial-titles") {
    const items = url.searchParams.get("direction") === "payable" ? [] : titles;
    return { items, pagination: { total: items.length, limit: 100, offset: 0 } };
  }
  if (path === "/financial-entries") return { items: [], pagination: { total: 0, limit: 100, offset: 0 } };
  if (path === "/financial-entries/aggregate") return { items: [{ count: 3, inflow: 2010, outflow: 615 }] };
  return [];
}

export async function verifyFinance(page, origin) {
  await page.setViewportSize({ width: 390, height: 812 });
  await page.goto(new URL(financePath, origin).href);
  const monthly = page.getByText("Entradas × saídas · 6 meses", { exact: true });
  const accounts = page.getByText("Conciliação por conta", { exact: true });
  await monthly.waitFor({ timeout: 10000 });
  await collapseMobileSidebar(page);
  const [chart, aside] = await Promise.all([monthly.boundingBox(), accounts.boundingBox()]);
  const monthButtons = page.getByRole("group", { name: "Meses do fluxo de caixa" }).getByRole("button");
  assert.equal(await monthButtons.count(), 6);
  assert.ok(chart && aside && aside.y > chart.y + chart.height, `Em 390 px, os painéis estão lado a lado: ${JSON.stringify({ chart, aside })}`);
  const overflow = await page.locator(".ps-conteudo__rolagem").evaluate((element) => {
    const boundary = element.getBoundingClientRect();
    return {
      client: element.clientWidth,
      scroll: element.scrollWidth,
      outside: [...element.querySelectorAll("*")]
        .filter((child) => child.getBoundingClientRect().right > boundary.right + 1)
        .slice(0, 12)
        .map((child) => child.getAttribute("class") ?? child.tagName),
    };
  });
  assert.equal(overflow.scroll, overflow.client, JSON.stringify(overflow));
  assert.equal(await page.getByText(/Resumo do servidor/).count(), 0);
  const row = page.getByRole("row", { name: /Oficina Horizonte/ });
  await row.waitFor({ timeout: 7000 });
  const balance = row.getByRole("cell", { name: /^R\$\s*640,00$/ }).first();
  assert.equal(await balance.evaluate((cell) => cell.scrollWidth <= cell.clientWidth), true);
  await row.click();
  const customer = await row.getByRole("cell", { name: "Oficina Horizonte", exact: true }).evaluate((cell) => cell.clientWidth);
  assert.ok(customer >= 80, `O nome do cliente ficou com ${customer} px`);
  await page.locator(".pat-ab-detail-row").getByText("FAT-110").waitFor({ timeout: 3000 });
}

export async function collapseMobileSidebar(page) {
  const sidebar = page.locator(".ps-sb");
  if (await sidebar.getAttribute("data-estado") !== "aberta") return;
  await sidebar.locator(".ps-sb__borda").click();
  await page.waitForFunction(() => document.querySelector(".ps-sb")?.getBoundingClientRect().width <= 75);
}
