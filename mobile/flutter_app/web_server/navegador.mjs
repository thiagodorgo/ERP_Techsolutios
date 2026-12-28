import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";

const run = promisify(execFile);
const webPort = 3810;
const webRoot = `http://autoridade.localhost:${webPort}/`;
const webPath = `http://127.0.0.1:${webPort}/autoridade/`;
const api = readOrigin("API_BASE_URL", "http://127.0.0.1:3811");
const portal = readOrigin("PORTAL_BASE_URL", "http://127.0.0.1:3812");
const origins = new Set([new URL(webRoot).origin, new URL(webPath).origin, api, portal]);
const bundle = resolve(process.env.AUTHORITY_WEB_BUILD ?? "build/web");
const screenshots = process.env.AUTHORITY_WEB_SCREENSHOTS;
const NO_STORE = { "cache-control": "private, no-store" };
const prefix = "/portal/v1/authority-mobile";
const removals = `${prefix}/removals`;
const username = "autoridade-fp9";
const password = "senha-sintetica-fp9";
const token = "token-fp9-opaco-sintetico";
const authorityName = "Autoridade FP9";
const listMarker = "FP9-LISTA-EM-MEMORIA-4B9DE117";
const plate = "TST1A23";
const draft = "FP9-RASCUNHO-EM-MEMORIA";
const desktop = { width: 1440, height: 900 };
const mobile = { width: 390, height: 812 };
const mock = { reads: 0, posts: [], logouts: 0, expired: false, requests: [], errors: [] };
let directory;
let site;
let container;
const servers = [];

function readOrigin(name, fallback) {
  const value = process.env[name] ?? fallback;
  assert.equal(new URL(value).origin, value, `${name} deve ser só a origem`);
  return value;
}

async function listen(origin, serve) {
  const url = new URL(origin);
  const server = createServer(async (request, response) => {
    const origin = request.headers.origin;
    try {
      assert.ok(!origin || origins.has(origin));
      response.setHeader("Access-Control-Allow-Origin", origin ?? new URL(webPath).origin);
      response.setHeader("Access-Control-Allow-Headers", "content-type, x-authority-session");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      response.setHeader("Vary", "Origin");
      if (request.method === "OPTIONS") {
        response.writeHead(204, NO_STORE).end();
        return;
      }
      assert.equal(request.headers.authorization, undefined);
      const { pathname, search } = new URL(request.url, url);
      mock.requests.push(`${request.method} ${pathname}`);
      const [status, body] = await serve(request, pathname, search);
      response.writeHead(status, {
        "content-type": "application/json",
        // Sem NO_STORE (M-20), a lista fica elegível para cache HTTP.
        expires: "Fri, 01 Jan 2100 00:00:00 GMT",
        ...NO_STORE,
      }).end(JSON.stringify(body));
    } catch (error) {
      mock.errors.push(error);
      response.writeHead(500, NO_STORE).end();
    }
  });
  await new Promise((ready, fail) => {
    server.once("error", fail);
    server.listen(Number(url.port), url.hostname, ready);
  });
  servers.push(server);
}

async function jsonBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function ok(data) {
  return [200, { data }];
}

async function serveApi(request, path, search) {
  assert.equal(path, "/api/v1/auth/login");
  assert.equal(search, "");
  assert.equal(request.method, "POST");
  assert.equal(request.headers["x-authority-session"], undefined);
  const body = await jsonBody(request);
  assert.equal(body.username, username);
  assert.equal(body.password, password);
  assert.equal(body.challengeId, "fp9-desafio");
  assert.match(body.solution, /^\d+$/);
  mock.expired = false;
  return ok({ principal_kind: "authority", session: token });
}

async function servePortal(request, path, search) {
  if (path === `${prefix}/challenge`) {
    assert.equal(request.method, "POST");
    assert.equal(request.headers["x-authority-session"], undefined);
    return ok({ challengeId: "fp9-desafio", salt: "fp9-sal", difficulty: 1 });
  }
  assert.equal(request.headers["x-authority-session"], token);
  assert.ok(!search.includes(token));
  if (path === `${prefix}/logout`) {
    assert.equal(request.method, "POST");
    mock.logouts++;
    return ok({});
  }
  if (mock.expired) return [401, { error: "session_expired" }];
  if (path === `${prefix}/bootstrap`) {
    assert.equal(request.method, "POST");
    return ok({
      principal_kind: "authority",
      authorityName,
      locationNoticeRequired: false,
      unit: { id: "unidade-fp9" },
      capabilities: ["request_removal", "my_requests", "profile"],
    });
  }
  assert.equal(path, removals);
  if (request.method === "POST") {
    mock.posts.push(await jsonBody(request));
    return ok({ received: true });
  }
  assert.equal(request.method, "GET");
  assert.equal(new URLSearchParams(search).get("limit"), "50");
  mock.reads++;
  return ok({ items: [{
    client_action_id: "fp9-confirmado",
    plate,
    location_note: listMarker,
    requested_at: new Date().toISOString(),
    situation: "received",
  }], next_cursor: null });
}

function docker(...args) {
  return run("docker", args, { timeout: 30_000 });
}

async function startNginx() {
  await docker("start", container);
  await expect.poll(async () => {
    const response = await fetch(`http://127.0.0.1:${webPort}/index.html`).catch(() => null);
    if (!response) return 0;
    await response.body.cancel();
    return response.status;
  }, { message: "nginx pronto na porta local" }).toBe(200);
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "fp9-navegador-"));
  site = join(directory, "site");
  await cp(bundle, site, { recursive: true });
  await cp(bundle, join(site, "autoridade"), { recursive: true });
  const headers = (await readFile(new URL("./security-headers.conf.template", import.meta.url), "utf8"))
    .replaceAll("${API_BASE_URL}", api).replaceAll("${PORTAL_BASE_URL}", portal);
  const headersPath = join(directory, "security-headers.conf");
  await writeFile(headersPath, headers);
  await listen(api, serveApi);
  await listen(portal, servePortal);
  const { stdout } = await docker("create",
    "-p", `127.0.0.1:${webPort}:8080`,
    "-v", `${site}:/usr/share/nginx/html:ro`,
    "-v", `${headersPath}:/etc/nginx/security-headers.conf:ro`,
    "-v", `${join(import.meta.dirname, "nginx.conf.template")}:/etc/nginx/conf.d/default.conf:ro`,
    "nginx:alpine");
  container = stdout.trim();
  await startNginx();
  if (screenshots) await mkdir(screenshots, { recursive: true });
});

after(async () => {
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
  if (container) {
    await docker("stop", "--time", "1", container);
    await docker("rm", container);
  }
  assert.deepEqual(mock.errors, [], "contratos observados nos servidores dublados");
});

function observe(context) {
  const external = new Set();
  const violations = [];
  const leaked = new Set();
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && !origins.has(url.origin)) external.add(url.href);
    if (url.href.includes(token)) leaked.add(url.pathname);
  });
  context.on("console", (message) => {
    if (message.type() === "error" && /content.security.policy|wasm-unsafe-eval/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  return async () => {
    for (const page of context.pages()) {
      violations.push(...await page.evaluate(() => globalThis.fp9CspViolations ?? []));
      assert.ok(!/FP9-LISTA|token-fp9/.test(await page.title()), "dado sintético apareceu no título");
    }
    assert.deepEqual([...external], [], "requisições a terceiros");
    assert.deepEqual(violations, [], "violações de CSP");
    assert.deepEqual([...leaked], [], "credencial apareceu na URL");
  };
}

async function attachCspListener(context) {
  await context.addInitScript(() => {
    globalThis.fp9CspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      globalThis.fp9CspViolations.push(`${event.violatedDirective}: ${event.blockedURI}`);
    });
  });
}

function button(page, name) {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

function visibleText(page, label) {
  return page.getByText(label, { exact: typeof label === "string" }).or(page.getByLabel(label));
}

async function enableSemantics(page) {
  // O controle de acessibilidade do Flutter fica um pixel fora da viewport.
  await page.locator("flt-semantics-placeholder").dispatchEvent("click", {}, { timeout: 15_000 });
}

async function go(page, base, route) {
  // Alterar o fragmento mantém a mesma instância Flutter e exercita o roteador.
  await page.evaluate((route) => { location.hash = route; }, route);
  await expect(page).toHaveURL(`${base}#${route}`);
}

async function enter(page, base) {
  await expect(button(page, "Entrar")).toBeEnabled();
  await typeInto(page, /Usuário/, username);
  await typeInto(page, /Senha/, password);
  await button(page, "Entrar").click();
  await expect(page).toHaveURL(`${base}#/authority`);
  await expect(visibleText(page, /Autoridade FP9/).first()).toBeVisible();
}

async function typeInto(page, name, text) {
  await page.getByLabel(name).and(page.locator("input, textarea")).click();
  // O foco do DOM chega antes do quadro que liga o editor ao TextField.
  await page.evaluate(() => new Promise((ready) => {
    requestAnimationFrame(() => requestAnimationFrame(() => ready()));
  }));
  await page.keyboard.insertText(text);
}

async function workerReady(page, base) {
  await page.waitForFunction((worker) =>
    navigator.serviceWorker.controller?.scriptURL === worker, `${base}sw.js`);
  assert.deepEqual(await page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistrations()).map(({ active }) => active?.scriptURL)),
  [`${base}sw.js`]);
}

async function capture(page, name) {
  if (screenshots) await page.screenshot({ path: join(screenshots, `${name}.png`) });
}

test("T-12 — os cabeçalhos saem do servidor de verdade", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: mobile });
    await attachCspListener(context);
    const clean = observe(context);
    const page = await context.newPage();
    for (const [path, status, cache] of [
      ["index.html", 200, "no-store"],
      ["sw.js", 200, "no-store"],
      ["flutter_bootstrap.js", 200, "no-store"],
      ["main.dart.js", 200, "no-cache"],
      ["ausente", 404, "no-cache"],
      ["main.dart.js.map", 404, "no-cache"],
    ]) {
      const response = await context.request.get(webPath + path, {
        headers: { "accept-encoding": "gzip" },
      });
      assert.equal(response.status(), status, path);
      const headers = response.headers();
      assert.equal(headers["content-security-policy"], [
        "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'",
        "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:", "font-src 'self'",
        `connect-src 'self' ${api} ${portal}`, "worker-src 'self'", "object-src 'none'",
        "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
      ].join("; "), path);
      assert.equal(headers["x-content-type-options"], "nosniff", path);
      assert.equal(headers["referrer-policy"], "no-referrer", path);
      assert.equal(headers["x-robots-tag"], "noindex", path);
      assert.equal(headers["strict-transport-security"], "max-age=31536000", path);
      assert.equal(headers["permissions-policy"], "camera=(), microphone=(), geolocation=()", path);
      assert.equal(headers["cache-control"], cache, path);
      if (path === "main.dart.js") {
        assert.equal(headers["content-encoding"], "gzip");
      }
      await response.dispose();
    }
    await page.goto(webRoot);
    await enableSemantics(page);
    const login = button(page, "Entrar");
    await expect(login).toBeInViewport({ ratio: 1 });
    const bounds = await login.boundingBox();
    assert.ok(bounds && bounds.width >= 44 && bounds.height >= 44, "alvo de toque de Entrar em 390×812");
    await workerReady(page, webRoot);
    await capture(page, "390-entrar");
    // A casca também protege editores criados depois do carregamento.
    const autocomplete = await page.evaluate(async () => {
      const form = document.createElement("form");
      const editor = document.createElement("input");
      editor.autocomplete = "on";
      form.append(editor);
      document.body.append(form);
      await Promise.resolve();
      const initial = [form.autocomplete, editor.autocomplete];
      editor.autocomplete = "on";
      await Promise.resolve();
      const updated = editor.autocomplete;
      form.remove();
      return [...initial, updated];
    });
    assert.deepEqual(autocomplete, ["off", "off", "off"], "autocomplete de editor novo ou reconfigurado");
    await expect(page.getByLabel(/^Usuário/).and(page.locator("textarea"))).toHaveAttribute("autocomplete", "off");
    await expect(page.getByLabel(/^Senha/).and(page.locator('input[type="password"]'))).toHaveAttribute("autocomplete", "off");
    const transfer = await page.evaluate(() =>
      [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")]
        .reduce((bytes, entry) => bytes + entry.transferSize, 0));
    assert.ok(transfer > 0);
    console.log(`T-12 primeira carga em subdomínio: ${transfer} bytes transferidos`);
    await clean();
    const missing = await page.goto(webRoot + "ausente");
    assert.equal(missing.status(), 404);
    await clean();
  } finally {
    await browser.close();
  }
});

async function checkStorage(context, page) {
  assert.deepEqual(await context.cookies(), []);
  const markers = ["FP9-LISTA-EM-MEMORIA", draft, "token-fp9-opaco", username, password, plate];
  const storage = await page.evaluate(async (markers) => {
    const contents = [];
    for (const cacheName of await caches.keys()) {
      if (cacheName === "fp9-cache-alheio") continue;
      const cache = await caches.open(cacheName);
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        const body = await response.text();
        contents.push({
          url: request.url,
          hasData: markers.some((marker) => body.includes(marker)),
        });
      }
    }
    return {
      local: Object.keys(localStorage),
      session: Object.keys(sessionStorage),
      databases: (await indexedDB.databases()).map(({ name }) => name),
      contents,
    };
  }, markers);
  assert.deepEqual(storage.local, []);
  assert.deepEqual(storage.session, []);
  assert.deepEqual(storage.databases, []);
  assert.ok(storage.contents.length > 0, "a casca precisa estar no Cache Storage");
  for (const { url, hasData } of storage.contents) {
    assert.ok(url.startsWith(webPath), url);
    assert.doesNotMatch(url, /\/(?:portal|api)\/|dados-sinteticos\.json|flutter_service_worker\.js/);
    assert.equal(hasData, false, url);
  }
}

async function findProfileMarkers(profile) {
  const matches = [];
  const markers = Object.entries({
    lista: listMarker, rascunho: draft, token, placa: plate, usuario: username, senha: password,
  }).map(([name, value]) => [name, [Buffer.from(value), Buffer.from(value, "utf16le")]]);
  for (const entry of await readdir(profile, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const content = await readFile(join(entry.parentPath ?? entry.path, entry.name));
    for (const [name, encodings] of markers) {
      if (encodings.some((marker) => content.includes(marker))) {
        matches.push({ file: entry.name, mark: name });
      }
    }
  }
  return matches;
}

test("T-13 — fechar a aba não deixa nada e sem internet só abre a casca", { timeout: 210_000 }, async () => {
  const profile = join(directory, "chromium");
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", viewport: desktop });
  let lastUrl;
  try {
    await attachCspListener(context);
    const clean = observe(context);
    const [page] = context.pages();
    await page.goto(webPath + "#/work-orders");
    await enableSemantics(page);
    await expect(page).toHaveURL(webPath + "#/entrar");
    await workerReady(page, webPath);
    await capture(page, "1440-entrar");
    await enter(page, webPath);
    await capture(page, "1440-inicio");
    await page.setViewportSize(mobile);
    await capture(page, "390-inicio");
    await page.setViewportSize(desktop);

    await go(page, webPath, "/authority/my-requests");
    await expect(visibleText(page, listMarker).first()).toBeVisible();
    await context.setOffline(true);
    await expect(visibleText(page, /Sem conexão\. Última atualização: hoje \d{2}:\d{2}/i).first()).toBeVisible();
    await expect(visibleText(page, listMarker).first()).toBeVisible();
    await capture(page, "1440-pedidos-sem-rede");
    await page.setViewportSize(mobile);
    await capture(page, "390-pedidos-sem-rede");
    await page.setViewportSize(desktop);

    await go(page, webPath, "/authority/request-removal");
    await typeInto(page, /Placa do veículo/, plate);
    await typeInto(page, /Local do veículo/, draft);
    const submit = button(page, "Pedir remoção").last();
    await expect(visibleText(page, /O pedido só sai com internet/).first()).toBeVisible();
    await expect(submit).toBeDisabled();
    assert.equal(mock.posts.length, 0);
    const readBeforeReconnect = mock.reads;
    await context.setOffline(false);
    await expect(submit).toBeEnabled();
    await expect.poll(() => mock.reads).toBeGreaterThan(readBeforeReconnect);
    assert.equal(mock.posts.length, 0, "reconectar não envia o rascunho");
    await capture(page, "1440-pedir");
    await page.setViewportSize(mobile);
    await capture(page, "390-pedir");
    await page.setViewportSize(desktop);
    await submit.click();
    await expect(visibleText(page, /^Pedido enviado(?:\n|$)/).first()).toBeVisible();
    assert.equal(mock.posts.length, 1);
    assert.equal(mock.posts[0].location, draft);
    assert.equal(mock.posts[0].plate, plate);
    assert.ok(mock.posts[0].client_action_id);

    await go(page, webPath, "/authority/profile");
    const dark = page.getByLabel(/^Escuro/).first();
    await dark.click();
    await expect(page.getByLabel(/^Escuro.*em uso/).first()).toBeVisible();
    await capture(page, "1440-perfil");
    await page.setViewportSize(mobile);
    await capture(page, "390-perfil");
    await page.setViewportSize(desktop);
    await button(page, "Sair").click();
    await expect(page).toHaveURL(webPath + "#/entrar");
    await expect.poll(() => mock.logouts).toBe(1);
    await page.goBack();
    await expect(page).toHaveURL(webPath + "#/entrar");

    await enter(page, webPath);
    await go(page, webPath, "/authority/profile");
    await expect(page.getByLabel(/^Claro.*em uso/).first()).toBeVisible();
    await page.getByLabel(/^Escuro/).first().click();
    await expect(page.getByLabel(/^Escuro.*em uso/).first()).toBeVisible();
    await go(page, webPath, "/authority/request-removal");
    await typeInto(page, /Local do veículo/, draft);
    mock.expired = true;
    await button(page, "Pedir remoção").last().click();
    await expect(page).toHaveURL(webPath + "#/entrar");
    await expect(visibleText(page, /O seu acesso terminou/).first()).toBeVisible();
    assert.equal(mock.logouts, 1);
    await checkStorage(context, page);
    await enter(page, webPath);
    await go(page, webPath, "/authority/profile");
    await expect(page.getByLabel(/^Claro.*em uso/).first()).toBeVisible();
    await go(page, webPath, "/authority/request-removal");
    await expect(visibleText(page, /Falta: placa, local, motivo/).first()).toBeVisible();
    await go(page, webPath, "/authority/my-requests");
    await expect(visibleText(page, listMarker).first()).toBeVisible();

    await writeFile(join(site, "autoridade/dados-sinteticos.json"), '{"foraDaCasca":true}');
    const result = await page.evaluate(async () => (await fetch("dados-sinteticos.json")).json());
    assert.deepEqual(result, { foraDaCasca: true });
    await checkStorage(context, page);
    await clean();
    lastUrl = page.url();
    const other = await context.newPage();
    await other.goto(lastUrl);
    await enableSemantics(other);
    await expect(other).toHaveURL(webPath + "#/entrar");
    await expect(visibleText(other, listMarker)).toHaveCount(0);
    await other.close();
  } finally {
    await context.close();
  }

  assert.deepEqual(await findProfileMarkers(profile), [], "dados gravados no perfil Chromium");
  const reopened = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    viewport: desktop,
    args: ["--restore-last-session"],
    ignoreDefaultArgs: ["about:blank"],
  });
  try {
    await attachCspListener(reopened);
    const clean = observe(reopened);
    const [page] = reopened.pages();
    await enableSemantics(page);
    await expect(page).toHaveURL(webPath + "#/entrar");
    await expect(visibleText(page, listMarker)).toHaveCount(0);
    await workerReady(page, webPath);

    const previousCache = await page.evaluate(async () => {
      const [name] = await caches.keys();
      await caches.open("fp9-cache-alheio");
      return name;
    });
    const worker = join(site, "autoridade/sw.js");
    const script = await readFile(worker, "utf8");
    assert.match(script, /\$\{cachePrefix\}v\d+/);
    await writeFile(worker, script.replace(/\$\{cachePrefix\}v\d+/, "${cachePrefix}v-ci"));
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration()).waiting !== null);
    await page.close();
    const restored = await reopened.newPage();
    await restored.goto(lastUrl);
    await enableSemantics(restored);
    await workerReady(restored, webPath);
    await restored.waitForFunction(async (previous) => {
      const names = await caches.keys();
      return !names.includes(previous) && names.includes("fp9-cache-alheio") &&
        names.some((name) => name.endsWith(":v-ci"));
    }, previousCache);

    await docker("stop", "--time", "1", container);
    await reopened.setOffline(true);
    const readBeforeOffline = mock.reads;
    const offline = await reopened.newPage();
    await offline.goto(lastUrl);
    await enableSemantics(offline);
    await expect(offline).toHaveURL(webPath + "#/entrar");
    await expect(visibleText(offline, /Sem conexão\. Para entrar/).first()).toBeVisible();
    await expect(button(offline, "Entrar")).toBeDisabled();
    await expect(visibleText(offline, listMarker)).toHaveCount(0);
    await workerReady(offline, webPath);
    assert.equal(mock.reads, readBeforeOffline);
    await checkStorage(reopened, offline);
    await clean();

    const fresh = await chromium.launch();
    try {
      const cold = await fresh.newContext({ offline: true });
      const coldPage = await cold.newPage();
      await assert.rejects(coldPage.goto(webPath), /ERR_(?:INTERNET_DISCONNECTED|CONNECTION_REFUSED)/);
      assert.equal(cold.serviceWorkers().length, 0);
    } finally {
      await fresh.close();
    }

  } finally {
    await reopened.close();
  }
});

// T-16 pertence à F7. A b2 e a tela de fotos ainda não fazem parte deste build.
