import { expect, test, type Page } from "@playwright/test";

import { appearanceStorageKey, type Appearance } from "../../frontend/src/modules/appearance/appearance.storage.js";
import { authSessionStorageKey } from "../../frontend/src/modules/auth/auth.storage.js";
import { mockSession } from "../../frontend/src/mocks/auth/context.js";
import { getMockNavigationMenu } from "../../frontend/src/modules/navigation/navigation.mock.js";

const grants = [
  "financial_entries:read", "financial_entries:create", "financial_titles:read", "financial_accounts:read",
  "yard:read", "charging:settle", "screen:impound_settlement", "screen:patios.cash", "screen:finance.statement", "screen:finance.reconciliation",
  // A Baixa agrupada lê os títulos a receber: sem esta tela liberada, o Financeiro não consulta nem oferece a baixa.
  "screen:finance.receivables",
];
const yards = [
  { id: "patio-centro", name: "Pátio Centro", code: "C", isActive: true },
  { id: "patio-norte", name: "Pátio Norte", code: "N", isActive: true },
];
const titles = Array.from({ length: 20 }, (_, index) => ({
  id: `title-${index}`, document: `NF ${101 + index}`, partyName: `Cliente ${101 + index}`,
  direction: "receivable", partyType: "customer", amount: 100, paidAmount: 0, abatementAmount: 0, openBalanceCents: 10000,
  currency: "BRL", dueDate: "2026-12-20", status: "open", competencia: "2026-12", yardId: yards[0].id,
  overdue: false, active: true, createdAt: "2026-12-01T12:00:00.000Z",
}));

function listing(items: readonly unknown[]) {
  return { items, pagination: { limit: 100, offset: 0, total: items.length } };
}

async function prepareFinance(page: Page) {
  const context = {
    tenantId: "org-e2e", tenantName: "Organização de teste", tenantStatus: "active",
    branchId: "filial-e2e", branchName: "Matriz", role: "manager", permissions: grants,
    enabledModules: ["finance", "patios"], scope: "tenant",
  };
  const session = {
    ...mockSession,
    tenant: { id: context.tenantId, name: context.tenantName },
    user: { ...mockSession.user, roles: ["Gestor Operacional"], permissions: grants },
    contexts: [context],
  };
  await page.addInitScript(({ sessionKey, session, context }) => {
    localStorage.setItem(sessionKey, JSON.stringify(session));
    localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(context));
  }, { sessionKey: authSessionStorageKey, session, context });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const headers = {
      "access-control-allow-origin": request.headers().origin ?? "*",
      "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET, OPTIONS",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (request.method() !== "GET") return route.fulfill({ status: 405, headers });
    switch (pathname) {
      case "/api/v1/navigation/menu":
        return route.fulfill({ headers, json: {
          // A tela só abre o que o servidor concede: o menu simulado declara as mesmas telas da pessoa.
          data: getMockNavigationMenu().data,
          metadata: { governedPaths: [], effectivePermissions: grants, allowedScreenPermissions: grants.filter((key) => key.startsWith("screen:")) },
        } });
      case "/api/v1/yards":
        return route.fulfill({ headers, json: { data: listing(yards) } });
      case "/api/v1/yard-cash-sessions":
        return route.fulfill({ headers, json: { data: yards.map((yard, index) => ({
          yardId: yard.id, yardName: yard.name, accountName: "Caixa", problem: null, previous: null, others: [],
          current: index === 0 ? {
            id: "cx-centro", openedAt: "2026-12-28T11:02:00.000Z", openedBy: "Balcão", received: "0.00", expected: "100.00",
          } : null,
        })) } });
      case "/api/v1/financial-titles":
        return route.fulfill({ headers, json: listing(searchParams.get("direction") === "receivable" ? titles : []) });
      case "/api/v1/financial-accounts":
      case "/api/v1/financial-entries":
        return route.fulfill({ headers, json: listing([]) });
      default:
        return route.fulfill({ status: 404, headers, json: { error: { code: "NOT_FOUND", reason: "not_found" } } });
    }
  });
  const preferenceKey = appearanceStorageKey(context.tenantId, session.user.id);
  if (!preferenceKey) throw new Error("Sessão de teste sem chave de aparência");
  return preferenceKey;
}

async function checkAppearance(page: Page, preferenceKey: string, appearance: Appearance) {
  await page.evaluate(({ key, value }) => {
    localStorage.setItem(key, JSON.stringify({ financeiro: value }));
  }, { key: preferenceKey, value: appearance });
  await page.reload();
  await expect(page.locator(`[data-aparencia="${appearance}"]`).first()).toBeVisible();
  await page.locator("summary", { hasText: "Mais ações" }).click();
  const shortcuts = page.getByRole("group", { name: "Atalhos do Financeiro" });
  await expect(shortcuts.getByRole("button", { name: /Pátio Centro aberto/ })).toBeVisible();
  await expect(shortcuts.getByRole("button", { name: /Pátio Norte fechado/ })).toBeVisible();

  const batch = shortcuts.getByRole("button", { name: "Baixa agrupada" });
  await batch.focus();
  await expect(batch).toBeFocused();
  await page.keyboard.press("Enter");
  const modal = page.getByRole("dialog", { name: "Baixa agrupada" });
  await expect(modal).toBeVisible();
  const modalSize = await modal.boundingBox();
  expect(modalSize?.width ?? 0).toBeGreaterThan(modalSize?.height ?? 0);
  await modal.getByRole("combobox", { name: /^Pátio/ }).selectOption("patio-centro");
  const first = modal.locator("tr[data-row-key='title-0']");
  const second = modal.locator("tr[data-row-key='title-1']");
  await expect(first).toBeVisible();
  expect((await first.boundingBox())?.height).toBeLessThanOrEqual(44);
  await first.focus();
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await second.focus();
  await page.keyboard.press("Space");
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(second).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(second).toHaveAttribute("aria-expanded", "false");
  await expect(second).toBeFocused();

  await modal.getByRole("checkbox", { name: "Marcar NF 101 · Cliente 101", exact: true }).check();
  const footer = modal.locator(".baixa-agrupada__pe");
  const action = footer.getByRole("button", { name: "Continuar" });
  await expect(footer).toHaveCSS("position", "sticky");
  await expect(action).toBeEnabled();
  await expect(action).toBeInViewport({ ratio: 1 });
  await modal.locator("tr[data-row-key]").last().scrollIntoViewIfNeeded();
  await expect(action).toBeInViewport({ ratio: 1 });
  await test.info().attach(`baixa-agrupada-${appearance}`, { body: await modal.screenshot(), contentType: "image/png" });
  await footer.getByRole("button", { name: "Cancelar" }).click();
  await expect(modal).toHaveCount(0);
}

async function checkCashAndBatch(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  const preferenceKey = await prepareFinance(page);
  await page.goto("/finance");
  await test.step("Caixa e baixa agrupada", () => checkAppearance(page, preferenceKey, "A"));
}

test("T-J4-06-WEB: caixa e baixa agrupada em 1366×768", async ({ page }) => {
  await checkCashAndBatch(page, { width: 1366, height: 768 });
});

test("T-J4-06-WEB: caixa e baixa agrupada em 1440×900", async ({ page }) => {
  await checkCashAndBatch(page, { width: 1440, height: 900 });
});
