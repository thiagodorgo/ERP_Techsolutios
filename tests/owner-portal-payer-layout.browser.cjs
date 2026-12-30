// Execute com node --test tests/owner-portal-payer-layout.browser.cjs.
const assert = require("node:assert/strict");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require("@playwright/test");
const { build } = require("esbuild");

test("Pagador em 924 × 540: os dez campos e as ações cabem sem rolagem", { timeout: 60_000 }, async () => {
  const origin = "http://127.0.0.1:43129";
  const bundle = await build({
    entryPoints: [path.resolve(__dirname, "../portals/owner-portal/src/main.ts")],
    bundle: true,
    write: false,
    format: "iife",
    outdir: path.join(tmpdir(), "owner-portal-virtual"),
    define: { "import.meta.url": JSON.stringify(origin + "/main.js") },
  });
  const assets = new Map(bundle.outputFiles.map((file) => ["/" + path.basename(file.path), file.text]));
  const browser = await chromium.launch({ channel: process.env.OWNER_PORTAL_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ viewport: { width: 924, height: 540 }, serviceWorkers: "block" });
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/") {
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><link rel="stylesheet" href="/main.css"><div id="app"></div><script src="/main.js" defer></script></html>',
        });
      }
      if (assets.has(url.pathname)) {
        return route.fulfill({
          contentType: url.pathname.endsWith(".css") ? "text/css" : "text/javascript",
          body: assets.get(url.pathname),
        });
      }
      if (url.pathname.endsWith("/pow-worker.ts")) {
        return route.fulfill({
          contentType: "text/javascript",
          body: 'self.onmessage = () => self.postMessage({ ok: true, solution: "prova-sintetica" });',
        });
      }
      const responses = {
        "/portal/v1/owner/challenge": { challengeId: "desafio-sintetico", salt: "sintetico", difficulty: 1 },
        "/portal/v1/owner/lookup": { found: true, process: { ownerNameMasked: "P. E." }, session: "sessao-sintetica" },
        "/portal/v1/owner/dossier": {
          status: "ACTIVE_CUSTODY", statusLabel: "Em custódia", yardPublicName: "Pátio de Exemplo",
          yardPublicAddress: null, enteredAt: null, vehicle: { brand: null, model: null, color: null, year: null },
          charges: { items: [], totalDueLabel: "Sem débitos" }, deadlines: [], requirements: [],
          photos: { sets: [], availabilityLabel: "Sem fotos disponíveis" },
        },
      };
      if (!Object.hasOwn(responses, url.pathname)) return route.abort();
      return route.fulfill({ json: { data: responses[url.pathname] } });
    });
    await page.goto(origin);
    await page.locator("#plate").fill("TST1A23");
    await page.locator("#ownerDocument").fill("12345678901");
    await page.locator("#ownerDocument").press("Enter");
    await page.getByText("P. E.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Informar quem vai pagar" }).click();
    const dialog = page.getByRole("dialog", { name: "Quem vai pagar" });
    const fields = dialog.locator(".payer-dialog__fields");
    const size = await fields.evaluate((element) => ({
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    assert.equal(size.scrollHeight, size.height, "o formulário do pagador tem rolagem vertical");
    assert.equal(size.scrollWidth, size.width, "o formulário do pagador tem rolagem horizontal");

    const fieldsBox = await fields.boundingBox();
    const controls = await fields.locator("input, select").all();
    assert.equal(controls.length, 10);
    for (const control of controls) {
      const box = await control.boundingBox();
      assert.ok(box && box.y >= fieldsBox.y && box.y + box.height <= fieldsBox.y + fieldsBox.height,
        "um campo está parcialmente fora da área visível");
    }
    const city = await dialog.getByLabel("Cidade").boundingBox();
    const state = await dialog.getByLabel("Estado").boundingBox();
    assert.equal(city.y, state.y, "Cidade e Estado devem ficar na mesma linha");
    assert.ok(state.width < city.width, "Estado deve ocupar menos espaço que Cidade");
    const cancel = await dialog.getByRole("button", { name: "Cancelar" }).boundingBox();
    const submit = await dialog.getByRole("button", { name: "Salvar dados do pagador" }).boundingBox();
    assert.equal(cancel.y, submit.y, "os botões devem ficar alinhados");
    assert.equal(cancel.height, submit.height, "os botões devem ter a mesma altura");
    assert.ok(submit.x > cancel.x && submit.y + submit.height <= 540, "a ação principal deve ficar à vista, à direita");
  } finally {
    await browser.close();
  }
});
