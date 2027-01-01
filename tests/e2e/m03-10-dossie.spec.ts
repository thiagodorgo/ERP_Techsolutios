import { expect, test, type Page } from "@playwright/test";

import { authSessionStorageKey } from "../../frontend/src/modules/auth/auth.storage.js";
import { mockSession } from "../../frontend/src/mocks/auth/context.js";
import { getMockNavigationMenu } from "../../frontend/src/modules/navigation/navigation.mock.js";

const processId = "77777777-7777-4777-8777-777777777777";
const processApiPath = `/api/v1/impound-processes/${processId}`;
const dossierPath = `/patios/processos/${processId}`;
const fiscalPath = "/finance/documentos-fiscais";
const fiscalDestination = `${fiscalPath}?processId=${processId}`;
const statementPath = `${processApiPath}/charges/statement`;
const commentsPath = `${processApiPath}/charge-comments`;
const fiscalApiPath = "/api/v1/fiscal/documents";

// Exercita o navegador e o roteador de produção. A rede e a sessão são fixtures deste
// recorte visual. A quitação e as regras de saldo no banco são cobertas por T-M03-10-13-DB.
async function prepareDossier(page: Page, grants: readonly string[], cte = false) {
  const context = {
    tenantId: "org-e2e",
    tenantName: "Organização de teste",
    tenantStatus: "active",
    branchId: "filial-e2e",
    branchName: "Matriz",
    role: "manager",
    permissions: grants,
    enabledModules: ["patios", "finance"],
    scope: "tenant",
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

  const reads: URL[] = [];
  let confirmation: { version: number; origin: unknown; destination: unknown } | null = null;
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = {
      "access-control-allow-origin": request.headers().origin ?? "*",
      "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    reads.push(url);
    if (url.pathname === "/api/v1/navigation/menu") {
      return route.fulfill({ headers, json: {
        // A tela só abre o que o servidor concede: o menu simulado declara as mesmas telas da pessoa.
        data: getMockNavigationMenu().data,
        metadata: { governedPaths: [], effectivePermissions: grants, allowedScreenPermissions: grants.filter((key) => key.startsWith("screen:")) },
      } });
    }
    if (url.pathname === processApiPath) {
      return route.fulfill({ headers, json: {
        data: {
          id: processId, vehiclePlate: "TST0A00", status: "IN_REMOVAL", custodySeqHead: 1,
          ...(cte && { yardId: "patio-e2e", removalOriginCity: "Recife", removalDestinationCity: "Olinda" }),
        },
      } });
    }
    if (cte && url.pathname === `${processApiPath}/cte`) {
      if (request.method() === "POST") {
        expect(request.postDataJSON()).toMatchObject({
          confirmationVersion: 1, recipientRole: "OWNER", stateRegistration: "123456789",
        });
        return route.fulfill({ status: 503, headers, json: { error: { code: "CTE_DISPATCH_CLOSED", reason: "cte_dispatch_closed" } } });
      }
      return route.fulfill({ headers, json: { data: [] } });
    }
    if (cte && url.pathname === `${processApiPath}/cte/transport-confirmation`) {
      if (request.method() === "PUT") {
        const { expectedVersion, origin, destination } = request.postDataJSON();
        expect(expectedVersion).toBe(0);
        expect(origin).toEqual({ city: "Recife", uf: "PE", ibge: "2611606" });
        expect(destination).toEqual({ city: "Olinda", uf: "PE", ibge: "2609600" });
        confirmation = { version: 1, origin, destination };
      }
      return route.fulfill({ headers, json: { data: confirmation } });
    }
    if (url.pathname === statementPath) {
      return route.fulfill({ headers, json: { data: {
        processId, total: "123.45", paidTotal: "0.00", balance: "123.45",
        lines: [{ id: "removal", kind: "REMOVAL", quantity: "1.00", unitAmount: "123.45", totalAmount: "123.45" }],
      } } });
    }
    if (url.pathname === commentsPath) return route.fulfill({ headers, json: { data: [] } });
    if (url.pathname === fiscalApiPath) {
      return route.fulfill({ headers, json: {
        items: [],
        summary: { total: 0, byStatus: {}, stuck: 0, totalAmount: "0.00" },
        pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 1 },
      } });
    }
    return route.fulfill({ status: 404, headers, json: { error: { code: "NOT_FOUND", reason: "not_found" } } });
  });
  return reads;
}

async function checkDossierKeyboard(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await prepareDossier(page, [
    "impound:read", "charging:read", "screen:impound_charges", "fiscal_documents:read", "screen:finance.fiscalDocuments",
  ]);
  await page.goto(dossierPath);
  // As seções da ficha nascem recolhidas: a guia abre pela linha, também só com o teclado.
  const section = page.locator('button[data-row-key="liberacao"]');
  await section.focus();
  await page.keyboard.press("Enter");
  await expect(section).toHaveAttribute("aria-expanded", "true");
  const guide = page.locator(".m03-guia-debitos");
  await expect(guide.getByRole("heading", { name: "Guia de débitos" })).toBeVisible();
  await expect(guide.getByRole("button", { name: /Saldo devido:.*123,45/ })).toBeVisible();
  const fiscalLink = guide.getByRole("link", { name: "Documentos fiscais do processo" });
  await expect(fiscalLink).toHaveAttribute("href", fiscalDestination);
  await fiscalLink.scrollIntoViewIfNeeded();
  await expect(fiscalLink).toBeInViewport();
  const fiscalRead = page.waitForRequest((request) => new URL(request.url()).pathname === fiscalApiPath && request.method() === "GET");
  await fiscalLink.focus();
  await expect(fiscalLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/finance/documentos-fiscais\\?processId=${processId}$`));
  expect(new URL((await fiscalRead).url()).searchParams.getAll("processId")).toEqual([processId]);
}

test("T-M03-10-14-WEB: guia e destino fiscal por teclado a 390px", async ({ page }) => {
  await checkDossierKeyboard(page, { width: 390, height: 812 });
});

test("T-M03-10-14-WEB: guia e destino fiscal por teclado a 1366px", async ({ page }) => {
  await checkDossierKeyboard(page, { width: 1366, height: 768 });
});

test("T-M03-10-14-URL: perfil sem as chaves de tela vê o dossiê sem débitos e tem URL fiscal recusada", async ({ page }) => {
  const reads = await prepareDossier(page, ["impound:read", "charging:read", "fiscal_documents:read"]);
  await page.goto(dossierPath);
  await expect(page.getByRole("heading", { level: 1, name: /TST0A00/ })).toBeVisible();
  await page.getByRole("button", { name: "Abrir todas", exact: true }).click();
  await expect(page.locator('button[data-row-key="liberacao"]')).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("heading", { name: "Guia de débitos" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Documentos fiscais do processo" })).toHaveCount(0);
  await page.goto(fiscalDestination);
  await expect(page.getByText("Acesso não autorizado", { exact: true })).toBeVisible();
  expect(reads.filter(({ pathname }) => [statementPath, commentsPath, fiscalApiPath].includes(pathname))).toEqual([]);
});

test("T-16 confirmação de trajeto pelo teclado e releitura da versão", async ({ page }) => {
  await page.setViewportSize({ width: 924, height: 900 });
  await prepareDossier(page, ["impound:read", "fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:cte"], true);
  await page.goto(dossierPath);
  const panel = page.getByRole("region", { name: "Conhecimentos de transporte" });
  const open = panel.getByRole("button", { name: "Confirmar trajeto" });
  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Confirmar trajeto do transporte" });
  const origin = dialog.getByRole("group", { name: "Origem" });
  const destination = dialog.getByRole("group", { name: "Destino" });
  await expect(origin.getByLabel("Município", { exact: true })).toBeFocused();
  await expect(origin.getByLabel("Município", { exact: true })).toHaveValue("Recife");
  await expect(destination.getByLabel("Município", { exact: true })).toHaveValue("Olinda");
  await origin.getByLabel("Estado").selectOption("PE");
  await origin.getByLabel("Código do município (IBGE)").fill("2611606");
  await destination.getByLabel("Estado").selectOption("PE");
  await destination.getByLabel("Código do município (IBGE)").fill("2609600");
  await dialog.getByRole("button", { name: "Confirmar trajeto" }).click();
  await expect(panel.getByText("Trajeto confirmado.")).toBeVisible();
  await panel.getByRole("button", { name: "Revisar trajeto" }).click();
  await dialog.getByRole("combobox", { name: "Tomador", exact: true }).selectOption("OWNER");
  await dialog.getByLabel("Inscrição estadual do proprietário com CNPJ").fill("123456789");
  await dialog.getByRole("button", { name: "Conferir emissão" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("A emissão de CT-e está indisponível.");
});

test("T-16 consulta sem a chave de tela não oferece confirmação de trajeto", async ({ page }) => {
  const reads = await prepareDossier(page, ["impound:read", "fiscal_documents:read", "fiscal_documents:issue"], true);
  await page.goto(dossierPath);
  const panel = page.getByRole("region", { name: "Conhecimentos de transporte" });
  await expect(panel.getByText("Nenhum conhecimento de transporte")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Confirmar trajeto" })).toHaveCount(0);
  expect(reads.some((url) => url.pathname.endsWith("/cte/transport-confirmation"))).toBe(false);
});
