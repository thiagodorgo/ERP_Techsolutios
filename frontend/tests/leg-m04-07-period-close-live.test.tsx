import assert from "node:assert/strict";
import test from "node:test";

import { toFinancialPeriodStatusDto } from "../../src/modules/financial-period-closes/financial-period-close.dto";
import { all, calls, FINANCE, json, mount, plain, press, writes, type Call } from "./helpers/finance-live";

// B-LEG-M04-07 (07d) — o Fechamento já existe (B-SAN3-24); aqui fica preso que as pendências mostradas são as do servidor
// e que fechar só aparece para quem tem a ação.
const { FechamentoPage } = await import("../src/modules/finance/period-closes/FechamentoPage");

const server = (call: Call) => {
  if (call.path === "/financial-periods") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
  const one = /^\/financial-periods\/(\d{4}-\d{2})$/.exec(call.path);
  return one ? json(200, { data: toFinancialPeriodStatusDto(one[1], undefined, { blocking: { inDisputeTitles: 4, inDisputeTitleIds: [] }, informational: { unpaidTitles: 23, unreconciledEntries: 58 } }) }) : null;
};
const closeButtons = (root: Parameters<typeof all>[0]) => all(root, "button").filter((el) => /^Fechar/.test(plain(el).trim()) || /^Fechar/.test(el.getAttribute("aria-label") ?? ""));

test("07d fechamento mostra pendências do servidor e respeita ação", async () => {
  const closer = await mount(FechamentoPage, { url: "/finance/periods", permissions: [...FINANCE, "financial_period:read", "financial_period:close"], respond: server });
  assert.ok(calls.some((call) => /^\/financial-periods\/\d{4}-\d{2}$/.test(call.path)), "a situação do mês é lida do servidor");
  const action = closeButtons(closer.container)[0];
  assert.ok(action, "quem tem a ação vê Fechar");
  await press(action);
  const shown = plain(closer.container);
  for (const count of ["4", "23", "58"]) assert.match(shown, new RegExp(`(^|\\D)${count}(\\D|$)`), `pendência ${count} do servidor`);
  assert.equal(writes().length, 0, "abrir a confirmação não fecha o mês");
  await closer.unmount();

  const reader = await mount(FechamentoPage, { url: "/finance/periods", permissions: [...FINANCE, "financial_period:read"], respond: server });
  assert.equal(closeButtons(reader.container).length, 0, "quem só lê não vê Fechar");
  await reader.unmount();
});
