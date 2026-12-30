import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";

// A montagem de teste usa a mesma origem para as duas APIs dubladas.
const origin = "http://127.0.0.1:3829";
const removals = "/portal/v1/authority-mobile/removals";
const target = "e05a7b26-32ec-481e-96d8-1d0394458656";
const photos = removals + "/" + target + "/photos";
const bundle = resolve(process.env.AUTHORITY_WEB_BUILD ?? "build/web");
const shots = process.env.AUTHORITY_WEB_SCREENSHOTS;
const plate = "ABC1D23";
const location = "Rua das Flores, 12";
const reason = "Veículo em local proibido";
const photoSamples = await Promise.all([
  readFile(new URL("./veiculo-ficticio-vista.jpg", import.meta.url)),
  readFile(new URL("./veiculo-ficticio-detalhe.jpg", import.meta.url)),
]);

const previousRequests = [
  ["MNO4P56", "Avenida Central, 970", "sent", 1],
  ["QRS7T89", "Rua das Oficinas, 88", "received", 3],
  ["UVW0X12", "Praça da Matriz, 45", "closed", 5],
].map(([plate, location_note, situation, days]) => ({
  plate, location_note, situation,
  requested_at: new Date(Date.now() - days * 86_400_000).toISOString(),
}));
const sizes = [
  { width: 390, height: 812 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const noStore = "private, no-store";
const prefix = "/portal/v1/authority-mobile";
const fakeSession = "sessao-sintetica-do-teste";

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function json(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": noStore,
  }).end(JSON.stringify(status === 200 ? { data: value } : { error: value }));
}

function mock() {
  const posts = [];
  const stored = new Map();
  const uploads = [];
  let logouts = 0;
  const errors = [];

  const server = createServer(async (request, response) => {
    const path = new URL(request.url, origin).pathname;
    const method = request.method;
    try {
      if (path === prefix + "/challenge") {
        assert.equal(method, "POST");
        return json(response, 200, { challengeId: "desafio", salt: "sal", difficulty: 1 });
      }
      if (path === "/api/v1/auth/login") {
        assert.equal(method, "POST");
        const login = JSON.parse(await body(request));
        if (login.username === "guincheiro") {
          return json(response, 401, { code: "AUTHENTICATION_FAILED" });
        }
        assert.equal(login.username, "autoridade-teste");
        return json(response, 200, { principal_kind: "authority", session: fakeSession });
      }
      if (path.startsWith(prefix + "/")) {
        assert.equal(request.headers["x-authority-session"], fakeSession);
        assert.equal(request.headers.authorization, undefined);
        if (path === prefix + "/bootstrap") {
          return json(response, 200, {
            principal_kind: "authority",
            authorityName: "Unidade Centro",
            capabilities: ["request_removal", "my_requests", "profile"],
            can_upload_photos: true,
            locationNoticeRequired: false,
          });
        }
        if (path === prefix + "/logout") {
          logouts++;
          return json(response, 200, {});
        }
        if (path === removals && method === "POST") {
          posts.push(JSON.parse(await body(request)));
          return json(response, 200, { received: true, photo_target_ref: target });
        }
        if (path === removals && method === "GET") {
          return json(response, 200, {
            items: [...posts.map((post) => ({
              client_action_id: post.client_action_id,
              plate: post.plate,
              location_note: post.location,
              legal_basis: post.reason,
              requested_at: new Date().toISOString(),
              situation: "received",
              photo_target_ref: target,
            })), ...(posts.length ? previousRequests : [])],
          });
        }
        if (path === photos && method === "POST") {
          assert.match(request.headers["content-type"], /^multipart\/form-data;/);
          const multipart = await body(request);
          const id = multipart.toString().match(/name="photo_client_action_id"\r\n\r\n([0-9a-f-]+)/)?.[1];
          assert.match(id ?? "", /^[0-9a-f-]{36}$/);
          const sample = photoSamples.find((photo) => multipart.includes(photo));
          assert.ok(sample);
          uploads.push(id);
          stored.set(id, sample);
          return json(response, 200, { status: "stored" });
        }
        if (path === photos && method === "GET") {
          return json(response, 200, [...stored.keys()].map((photo_ref) => ({
            photo_ref, content_type: "image/jpeg",
          })));
        }
        if (path.startsWith(photos + "/") && method === "GET") {
          const bytes = stored.get(path.slice(photos.length + 1));
          assert.ok(bytes);
          response.writeHead(200, {
            "Content-Type": "image/jpeg",
            "Cache-Control": noStore,
          }).end(bytes);
          return;
        }
        assert.fail("Rota da autoridade inesperada: " + path);
      }
      const file = resolve(bundle, path === "/" ? "index.html" : "." + path);
      if (!file.startsWith(bundle + sep)) {
        response.writeHead(404).end();
        return;
      }
      try {
        const content = await readFile(file);
        response.writeHead(200, {
          "Content-Type": types[extname(file)] ?? "application/octet-stream",
          "Cache-Control": "no-store",
        }).end(content);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        response.writeHead(404).end();
      }
    } catch (error) {
      errors.push(error);
      response.destroy();
    }
  });
  return { server, posts, uploads, stored, errors, logoutCount: () => logouts };
}

function button(page, name) {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

function visibleText(page, text) {
  return page.getByText(text).or(page.getByLabel(text));
}

async function semantics(page) {
  await page.locator("flt-semantics-placeholder").dispatchEvent("click");
}

async function go(page, path) {
  await page.evaluate((route) => { window.location.hash = route; }, path);
  await expect(page).toHaveURL(origin + "/#" + path);
}

async function typeInto(page, name, text, clear = false) {
  await page.getByLabel(name).and(page.locator("input, textarea")).click();
  await page.evaluate(() => new Promise((ready) =>
    requestAnimationFrame(() => requestAnimationFrame(ready))));
  if (clear) await page.keyboard.press("Control+a");
  await page.keyboard.insertText(text);
}

async function addPhoto(page, name, buffer) {
  await visibleText(page, /Adicionar foto/).first().click();
  const picker = page.waitForEvent("filechooser");
  await visibleText(page, /Galeria/).first().click();
  await (await picker).setFiles({ name, mimeType: "image/jpeg", buffer });
}

async function capture(page, size, screen) {
  if (shots) {
    const name = ["eaautorb-2812", size.width + "x" + size.height, screen].join("-");
    await page.screenshot({ path: join(shots, name + ".png") });
  }
}

test("FP-9 · entrar, enviar duas fotos, reenviar só a segunda, abrir o pedido e sair", {
  timeout: 140_000,
}, async () => {
  const api = mock();
  await new Promise((ready, reject) => {
    api.server.once("error", reject);
    api.server.listen(Number(new URL(origin).port), "127.0.0.1", ready);
  });
  let browser;
  let page;
  try {
    browser = await chromium.launch({
      executablePath: process.env.AUTHORITY_WEB_CHROME,
    });
    page = await browser.newPage({ viewport: sizes[0] });
    page.setDefaultTimeout(12_000);
    let photoPosts = 0;
    await page.route(origin + photos, async (route) => {
      if (route.request().method() !== "POST" || ++photoPosts !== 2) {
        await route.continue();
        return;
      }
      // O servidor recebe e grava a foto. Só a resposta para a tela se perde.
      const response = await route.fetch({ maxRetries: 0 });
      assert.equal(response.status(), 200);
      await route.abort("failed");
    });
    const external = new Set();
    page.on("request", (request) => {
      if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin) {
        external.add(new URL(request.url()).origin);
      }
    });

    await page.goto(origin + "/#/authority/profile");
    await semantics(page);
    await expect(page).toHaveURL(origin + "/#/entrar");
    for (const size of sizes) {
      await page.setViewportSize(size);
      await expect(button(page, "Entrar")).toBeInViewport();
      await capture(page, size, "entrar");
    }
    await page.setViewportSize(sizes[0]);
    await typeInto(page, /^Usuário/, "guincheiro");
    await typeInto(page, /^Senha/, "senha-do-teste");
    await button(page, "Entrar").click();
    await expect(visibleText(page, "Guincheiros entram pelo aplicativo no celular.").first()).toBeVisible();
    await expect(page).toHaveURL(origin + "/#/entrar");
    await typeInto(page, /^Usuário/, "autoridade-teste", true);
    await button(page, "Entrar").click();
    await expect(page).toHaveURL(origin + "/#/authority");
    await expect(visibleText(page, /Unidade Centro/).first()).toBeVisible();

    for (const size of sizes) {
      await page.setViewportSize(size);
      for (const [path, name, label] of [
        ["/authority", "inicio", /Unidade Centro/],
        ["/authority/request-removal", "pedir-remocao", /^Placa do veículo/],
        ["/authority/my-requests", "meus-pedidos-vazio", /Você ainda não pediu remoção/],
        ["/authority/profile", "perfil", /Unidade Centro/],
      ]) {
        await go(page, path);
        await expect(visibleText(page, label).first()).toBeVisible();
        await capture(page, size, name);
      }
    }

    await page.setViewportSize(sizes[0]);
    await go(page, "/authority/my-requests");
    await expect(visibleText(page, "Você ainda não pediu remoção").first()).toBeVisible();
    await go(page, "/authority/request-removal");
    await typeInto(page, /^Placa do veículo/, plate);
    await typeInto(page, /^Local do veículo/, location);
    await typeInto(page, /^Motivo/, reason);
    await page.keyboard.press("Tab");
    await addPhoto(page, "vista.jpg", photoSamples[0]);
    await expect(visibleText(page, /^Foto 1(?:\n|$)/).first()).toBeVisible();
    await addPhoto(page, "detalhe.jpg", photoSamples[1]);
    await expect(visibleText(page, /^Foto 2(?:\n|$)/).first()).toBeVisible();
    await button(page, "Pedir remoção").last().click();
    await expect(visibleText(page, /^Pedido enviado(?:\n|$)/).first()).toBeVisible();
    const retry = button(page, /Reenviar foto 2/)
      .or(visibleText(page, /Reenviar foto(?: 2)?/)).first();
    await expect(retry).toBeEnabled();
    for (const size of sizes) {
      await page.setViewportSize(size);
      await capture(page, size, "reenviar-foto");
    }
    await page.setViewportSize(sizes[0]);
    await retry.click();
    await expect(visibleText(page, "2 fotos enviadas.").first()).toBeVisible();
    assert.deepEqual(api.posts.map(({ client_action_id, ...data }) => data), [
      { plate, location, reason },
    ]);
    assert.equal(api.uploads.length, 3);
    assert.notEqual(api.uploads[0], api.uploads[1]);
    assert.equal(api.uploads[1], api.uploads[2]);
    assert.equal(api.stored.size, 2);
    assert.deepEqual([...api.stored.values()], photoSamples);

    // Em celular, a navegação fica abaixo das ações e não lança uma dica
    // sobre o rodapé da confirmação.
    const another = button(page, "Pedir outra");
    const navRequest = page.getByRole("tab", { name: /Pedir remoção/ });
    await another.scrollIntoViewIfNeeded();
    await expect(another).toBeInViewport();
    await another.click({ trial: true });
    await expect(navRequest).toBeInViewport();
    await navRequest.hover();
    await expect(page.locator('[role="tooltip"]')).toHaveCount(0);
    await another.click({ trial: true });
    await capture(page, sizes[0], "pedido-enviado-rodape");

    await go(page, "/authority/my-requests");
    const requestRow = button(page, new RegExp(plate));
    await expect(requestRow).toBeVisible();
    for (const example of previousRequests) {
      await expect(button(page, new RegExp(example.plate))).toBeVisible();
    }
    for (const size of sizes) {
      await page.setViewportSize(size);
      await capture(page, size, "meus-pedidos");
    }
    await page.setViewportSize(sizes[1]);
    await button(page, new RegExp("^Abrir pedido " + plate)).click();
    for (const size of sizes) {
      await page.setViewportSize(size);
      await expect(button(page, new RegExp("^Fechar pedido " + plate))).toBeVisible();
      await expect(visibleText(page, "Motivo: " + reason).first()).toBeVisible();
      await expect(visibleText(page, /Abrir a foto 2/).first()).toBeVisible();
      await expect(visibleText(page, "Ver fotos")).toHaveCount(0);
      await capture(page, size, "pedido-aberto");
    }
    await page.setViewportSize(sizes[1]);
    await expect(visibleText(page, /Abrir a foto 2/).first()).toBeVisible();

    await go(page, "/authority");
    await expect(button(page, new RegExp(plate))).toBeVisible();
    for (const size of sizes) {
      await page.setViewportSize(size);
      await capture(page, size, "inicio");
    }

    await go(page, "/authority/profile");
    await button(page, "Sair").click();
    await expect(page).toHaveURL(origin + "/#/entrar");
    await expect.poll(api.logoutCount).toBe(1);
    await page.goBack();
    await expect(page).toHaveURL(origin + "/#/entrar");
    await page.reload();
    await semantics(page);
    await expect(button(page, "Entrar")).toBeVisible();
    assert.deepEqual([...external], []);
    assert.deepEqual(api.errors.map((error) => error.message), []);
  } catch (error) {
    console.error("Pedidos:", api.posts.length, "tentativas de foto:", api.uploads.length,
      "fotos gravadas:", api.stored.size);
    const failure = process.env.AUTHORITY_WEB_FAILURE_SCREENSHOT;
    if (page && failure) await page.screenshot({ path: failure }).catch(() => {});
    const aria = process.env.AUTHORITY_WEB_FAILURE_ARIA;
    if (page && aria) {
      await page.locator("[aria-label]").evaluateAll((nodes) =>
        nodes.map((node) => ({
          role: node.getAttribute("role"),
          name: node.getAttribute("aria-label"),
        })).filter(({ name }) => /foto|galeria|câmera/i.test(name ?? ""))
      ).then((names) => writeFile(aria, JSON.stringify(names, null, 2))).catch(() => {});
    }
    throw error;
  } finally {
    await browser?.close();
    await new Promise((done) => api.server.close(done));
  }
});
