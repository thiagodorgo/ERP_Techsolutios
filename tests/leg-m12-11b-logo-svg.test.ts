import assert from "node:assert/strict";
import { signAccessToken } from "../src/modules/auth/index.js";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

// B-LEG-M12-11b — emenda E-M12-11b-A2-A3, item 3' (decisão do dono de 03/12: "bota SVG também"). O logo da filial
// aceita SVG SEM dependência nova: guardado como veio, exibido só por <img>, e o servidor recusa — uma forma por
// caso — `<script`, atributo `on*`, `javascript:`, `<foreignObject`, `<!DOCTYPE`, `<!ENTITY` e href/xlink:href que
// não comece com `#`. A resposta que entrega o SVG leva image/svg+xml, CSP `default-src 'none'; style-src
// 'unsafe-inline'` e nosniff. A allowlist do ambiente continua sem poder ligar SVG (caso A11 do gate).

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

const SVG_LIMPO = Buffer.from(
  '<?xml version="1.0" encoding="UTF-8"?>\n<!-- marca sintética de teste -->\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 120 40">' +
    '<defs><linearGradient id="g"><stop offset="0" stop-color="#1d4ed8"/></linearGradient></defs>' +
    '<style>.t{font-family:sans-serif;fill:#0f172a}</style>' +
    '<rect width="120" height="40" fill="url(#g)"/><use xlink:href="#g"/><text class="t" x="8" y="26">Filial</text></svg>',
  "utf8",
);

// Uma forma proibida por caso (a emenda pede um caso por forma).
const SVG_PROIBIDOS: readonly (readonly [string, string, string])[] = [
  ["<script", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "svg_script"],
  ["atributo on*", '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="1" height="1"/></svg>', "svg_event_handler"],
  ["javascript:", '<svg xmlns="http://www.w3.org/2000/svg"><a href="#x"><rect style="background:url(javascript:alert(1))"/></a></svg>', "svg_javascript_url"],
  ["<foreignObject", '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="10" height="10"><div>x</div></foreignObject></svg>', "svg_foreign_object"],
  ["<!DOCTYPE", '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>', "svg_doctype"],
  ["<!ENTITY", '<svg xmlns="http://www.w3.org/2000/svg"><!ENTITY x "y"><rect/></svg>', "svg_entity"],
  ["href externo", '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://exemplo.invalid/a.png"/></svg>', "svg_external_href"],
  ["xlink:href externo", '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="data:image/svg+xml,abc"/></svg>', "svg_external_href"],
];

const EXPECTED_CSP = "default-src 'none'; style-src 'unsafe-inline'";

function actor(tenantId = randomUUID(), permissions: readonly string[] = ["branches:read", "branches:create", "branches:update"]) {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions } as never;
}

function logoUpload(buffer: Buffer, fileName: string, mimeType: string) {
  return { entityType: "", entityId: "", file: uploadFile(buffer, fileName, mimeType) } as never;
}

async function setupServices() {
  const [branches, attachments] = await Promise.all([
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/attachments/attachment.service.js"),
  ]);
  branches.resetBranchRuntimeForTests();
  attachments.resetAttachmentRuntimeForTests();
  return {
    svc: branches.createMemoryBranchService(),
    attachments: await attachments.createDefaultAttachmentService(),
    BranchError: (await import("../src/modules/branches/branch.types.js")).BranchError,
  };
}

async function bodyBytes(body: Buffer | NodeJS.ReadableStream): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Buffer>) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------- guarda pura

test("B-LEG-M12-11b SVG: a guarda aceita o SVG limpo (declaração xml, comentário, gradiente, <use> com âncora interna)", async () => {
  const { inspectSafeSvg } = await import("../src/modules/evidence/safe-svg.js");
  assert.deepEqual(inspectSafeSvg(SVG_LIMPO), { ok: true });
});

for (const [forma, conteudo, motivo] of SVG_PROIBIDOS) {
  test(`B-LEG-M12-11b SVG: a guarda recusa ${forma} (motivo ${motivo})`, async () => {
    const { inspectSafeSvg } = await import("../src/modules/evidence/safe-svg.js");
    assert.deepEqual(inspectSafeSvg(Buffer.from(conteudo, "utf8")), { ok: false, reason: motivo });
  });
}

test("B-LEG-M12-11b SVG: a guarda recusa o que não é SVG (HTML, bytes não UTF-8, PNG)", async () => {
  const { inspectSafeSvg } = await import("../src/modules/evidence/safe-svg.js");
  assert.equal(inspectSafeSvg(Buffer.from("<html><body>x</body></html>", "utf8")).ok, false);
  assert.equal(inspectSafeSvg(Buffer.from([0x3c, 0x73, 0x76, 0x67, 0xff, 0xfe])).ok, false);
  assert.equal(inspectSafeSvg(PNG_BYTES).ok, false);
});

// ---------------------------------------------------------------- serviço (memória)

test("B-LEG-M12-11b SVG: SVG limpo é aceito como logo e devolvido byte a byte, como veio (sem rasterizar)", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Filial SVG", code: "SVG" });
  const { branch: updated, attachment } = await s.svc.uploadLogo(ctx, branch.id, logoUpload(SVG_LIMPO, "marca.svg", "image/svg+xml"));
  assert.equal(updated.logoAttachmentId, attachment.id);
  assert.equal(attachment.contentType, "image/svg+xml");
  const download = await s.svc.getLogoDownload(ctx, branch.id);
  assert.deepEqual(await bodyBytes(download.body), SVG_LIMPO);
});

for (const [forma, conteudo] of SVG_PROIBIDOS) {
  test(`B-LEG-M12-11b SVG: logo com ${forma} → 415 logo_unsafe_svg e o logo anterior fica intacto`, async () => {
    const s = await setupServices();
    const ctx = actor();
    const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Filial", code: "FIL" });
    const { attachment: anterior } = await s.svc.uploadLogo(ctx, branch.id, logoUpload(PNG_BYTES, "logo.png", "image/png"));
    await assert.rejects(
      () => s.svc.uploadLogo(ctx, branch.id, logoUpload(Buffer.from(conteudo, "utf8"), "marca.svg", "image/svg+xml")),
      (error: unknown) => error instanceof s.BranchError && error.statusCode === 415 && error.reason === "logo_unsafe_svg",
    );
    const intacta = await s.svc.get(ctx, branch.id);
    assert.equal(intacta.logoAttachmentId, anterior.id);
    assert.deepEqual(await bodyBytes((await s.svc.getLogoDownload(ctx, branch.id)).body), PNG_BYTES);
  });
}

test("B-LEG-M12-11b SVG: o gate único repete a guarda — anexo SVG com <script> pedido direto ao serviço de anexos → 415 content_unrecognized", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Filial", code: "FIL" });
  const [, conteudo] = SVG_PROIBIDOS[0];
  await assert.rejects(
    () =>
      s.attachments.createUploadedAttachment(
        ctx,
        "branch",
        branch.id,
        { entityType: "branch", entityId: branch.id, file: uploadFile(Buffer.from(conteudo, "utf8"), "marca.svg", "image/svg+xml") } as never,
        { allowSafeSvg: true },
      ),
    (error: unknown) =>
      typeof error === "object" && error !== null && (error as { statusCode?: number }).statusCode === 415 && (error as { reason?: string }).reason === "content_unrecognized",
  );
});

test("B-LEG-M12-11b SVG: sem o pedido da via (allowSafeSvg), nem o SVG limpo passa no gate único — a via genérica de anexos segue sem SVG", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Filial", code: "FIL" });
  await assert.rejects(
    () =>
      s.attachments.createUploadedAttachment(ctx, "branch", branch.id, {
        entityType: "branch",
        entityId: branch.id,
        file: uploadFile(SVG_LIMPO, "marca.svg", "image/svg+xml"),
      } as never),
    (error: unknown) => typeof error === "object" && error !== null && (error as { statusCode?: number }).statusCode === 415,
  );
});

test("B-LEG-M12-11b SVG: A11 preservado — allowlist COM image/svg+xml e SVG LIMPO, sem allowSafeSvg → content_unrecognized", async () => {
  const { verifyUploadContent, UploadGateError } = await import("../src/modules/evidence/upload-gate.js");
  await assert.rejects(
    () =>
      verifyUploadContent({
        via: "V2",
        buffer: SVG_LIMPO,
        declaredMimeType: "image/svg+xml",
        allowedMimeTypes: ["image/png", "image/svg+xml"],
        scan: { tenantId: "t1", evidenceId: "e1", clientEvidenceId: "c1" },
      }),
    (error: unknown) => error instanceof UploadGateError && error.kind === "content_unrecognized",
  );
});

// ---------------------------------------------------------------- rotas HTTP (app completo em memória)

test("B-LEG-M12-11b SVG: HTTP — upload do SVG limpo 200; a prévia sai image/svg+xml com CSP sem script e nosniff; SVG com script → 415", async () => {
  await withBranchApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.managerA, "manager");
    const created = await requestJson(baseUrl, "/api/v1/branches", { method: "POST", headers, body: { ...FILIAL_COMPLETA, name: "Matriz", code: "MTZ" } });
    assert.equal(created.status, 201);
    const branchId = created.body.data.id as string;

    const upload = await postLogo(baseUrl, branchId, headers, SVG_LIMPO, "marca.svg", "image/svg+xml");
    assert.equal(upload.status, 200, JSON.stringify(upload.body));
    assert.ok(upload.body.data.logoAttachmentId);

    const preview = await fetch(`${baseUrl}/api/v1/branches/${branchId}/logo`, { headers });
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/svg+xml");
    assert.equal(preview.headers.get("content-security-policy"), EXPECTED_CSP);
    assert.equal(preview.headers.get("x-content-type-options"), "nosniff");
    assert.match(preview.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), SVG_LIMPO);

    const [, conteudo] = SVG_PROIBIDOS[1];
    const unsafe = await postLogo(baseUrl, branchId, headers, Buffer.from(conteudo, "utf8"), "marca.svg", "image/svg+xml");
    assert.equal(unsafe.status, 415, JSON.stringify(unsafe.body));
    assert.equal(unsafe.body.error.reason, "logo_unsafe_svg");

    // PNG segue o egresso endurecido de sempre.
    const png = await postLogo(baseUrl, branchId, headers, PNG_BYTES, "logo.png", "image/png");
    assert.equal(png.status, 200);
    const pngPreview = await fetch(`${baseUrl}/api/v1/branches/${branchId}/logo`, { headers });
    assert.match(pngPreview.headers.get("content-type") ?? "", /image\/png/);
    assert.deepEqual(Buffer.from(await pngPreview.arrayBuffer()), PNG_BYTES);
  });
});

test("B-LEG-M12-11b SVG: HTTP — a via genérica de anexos continua recusando SVG declarado (só a rota do logo o declara)", async () => {
  await withBranchApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.managerA, "manager");
    const created = await requestJson(baseUrl, "/api/v1/branches", { method: "POST", headers, body: { ...FILIAL_COMPLETA, name: "Matriz", code: "MTZ" } });
    const branchId = created.body.data.id as string;
    const boundary = `----legm1211bsvg${randomUUID().replace(/-/g, "")}`;
    const parts = [
      `--${boundary}\r\nContent-Disposition: form-data; name="entity_type"\r\n\r\nbranch\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="entity_id"\r\n\r\n${branchId}\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="marca.svg"\r\nContent-Type: image/svg+xml\r\n\r\n`,
    ];
    const { tenantA, managerA } = seed;
    const token = await signAccessToken({ user_id: managerA.id, tenant_id: tenantA.id, email: managerA.email, roles: ["manager"] });
    const response = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": `multipart/form-data; boundary=${boundary}` },
      body: Buffer.concat([Buffer.from(parts.join(""), "utf8"), SVG_LIMPO, Buffer.from(`\r\n--${boundary}--\r\n`, "utf8")]),
    });
    assert.equal(response.status, 415, await response.text());
  });
});

type Seed = { tenantA: Tenant; managerA: User };

async function withBranchApi(callback: (context: { readonly baseUrl: string; readonly seed: Seed }) => Promise<void>): Promise<void> {
  const [{ createApp }, branches, attachments, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/branches/index.js"),
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  branches.resetBranchRuntimeForTests();
  attachments.resetAttachmentRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organizacao A", modules: ["dashboard"] });
  const managerA = core.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.com", roles: ["manager"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const baseUrl = await getBaseUrl(server);
  try {
    await callback({ baseUrl, seed: { tenantA, managerA } });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    branches.resetBranchRuntimeForTests();
    attachments.resetAttachmentRuntimeForTests();
  }
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function postLogo(baseUrl: string, branchId: string, headers: Record<string, string>, content: Buffer, fileName: string, mimeType: string) {
  const boundary = `----legm1211b${randomUUID().replace(/-/g, "")}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`, "utf8");
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const response = await fetch(`${baseUrl}/api/v1/branches/${branchId}/logo`, {
    method: "POST",
    headers: { ...headers, "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, content, tail]),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function requestJson(baseUrl: string, route: string, options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}
