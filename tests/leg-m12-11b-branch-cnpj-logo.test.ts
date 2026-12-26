import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { JPEG_BYTES, PDF_BYTES, PNG_BYTES, SVG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

// B-LEG-M12-11b — logo da organização (filial) e campos CNPJ/e-mail da empresa.
// Cobre: CNPJ com dígito verificador NO SERVIDOR (autoridade final), e-mail da empresa, busca por
// CNPJ, logo via storage único de anexos (entity_type 'branch') com limite de 1 MB e tipos PNG/JPG/SVG
// seguro (o SVG tem arquivo próprio: leg-m12-11b-logo-svg.test.ts), substituição com soft-delete do
// anterior, remoção, isolamento entre tenants, RBAC (branches:update p/ escrita) e que o PATCH
// público NÃO aceita forjar logoAttachmentId.

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

// CNPJs sintéticos de fixture (dígitos verificadores válidos pelo mod-11 da IN RFB 1.863/2018).
const CNPJ_VALIDO_A = "11.222.333/0001-81";
const CNPJ_VALIDO_B = "12345678000195";
const CNPJ_DV_ERRADO = "11.222.333/0001-82";
const CNPJ_REPETIDO = "11111111111111";

function actor(tenantId = randomUUID(), permissions: readonly string[] = ["branches:read", "branches:create", "branches:update"]) {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions } as never;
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
    listBranchAttachments: async (ctx: never, branchId: string) => {
      const service = await attachments.createDefaultAttachmentService();
      return service.listAttachments(ctx, "branch", branchId);
    },
    BranchError: (await import("../src/modules/branches/branch.types.js")).BranchError,
    AttachmentError: (await import("../src/modules/attachments/attachment.types.js")).AttachmentError,
  };
}

function logoUpload(buffer: Buffer, fileName: string, mimeType: string) {
  return { entityType: "", entityId: "", file: uploadFile(buffer, fileName, mimeType) } as never;
}

// ---------------------------------------------------------------- serviço (memória)

test("B-LEG-M12-11b: CNPJ mascarado entra como 14 dígitos; e-mail da empresa faz round-trip", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Matriz", code: "MTZ", cnpj: CNPJ_VALIDO_A, companyEmail: "contato@filial.example" });
  assert.equal(branch.cnpj, "11222333000181");
  assert.equal(branch.companyEmail, "contato@filial.example");
  const updated = await s.svc.update(ctx, branch.id, { cnpj: CNPJ_VALIDO_B });
  assert.equal(updated.cnpj, "12345678000195");
  await assert.rejects(() => s.svc.update(ctx, branch.id, { cnpj: null }), (e: unknown) => (e as { reason?: string }).reason === "branch_company_document_required");
  const cleared = await s.svc.update(ctx, branch.id, { companyEmail: null });
  assert.equal(cleared.cnpj, "12345678000195");
  assert.equal(cleared.companyEmail, null);
});

test("B-LEG-M12-11b: CNPJ inválido recusa NO SERVIDOR (DV errado, curto, repetido, com letras) → 400", async () => {
  const s = await setupServices();
  const ctx = actor();
  for (const invalid of [CNPJ_DV_ERRADO, "1122233300018", CNPJ_REPETIDO, "112223330001AB"]) {
    await assert.rejects(
      () => s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Inválida", code: "INV", cnpj: invalid }),
      (error: unknown) => error instanceof s.BranchError && error.statusCode === 400 && error.reason === "invalid_field",
      `cnpj ${invalid} deveria ser recusado`,
    );
  }
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Ok", code: "OK1", cnpj: CNPJ_VALIDO_A });
  await assert.rejects(
    () => s.svc.update(ctx, branch.id, { cnpj: CNPJ_DV_ERRADO }),
    (error: unknown) => error instanceof s.BranchError && error.statusCode === 400,
  );
});

test("B-LEG-M12-11b: e-mail da empresa inválido → 400", async () => {
  const s = await setupServices();
  const ctx = actor();
  await assert.rejects(
    () => s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "E-mail", code: "EML", companyEmail: "não-é-email" }),
    (error: unknown) => error instanceof s.BranchError && error.statusCode === 400 && error.reason === "invalid_field",
  );
});

test("B-LEG-M12-11b: busca do servidor casa CNPJ mascarado (só dígitos, mínimo 2)", async () => {
  const s = await setupServices();
  const ctx = actor();
  await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Matriz", code: "MTZ", cnpj: CNPJ_VALIDO_A });
  await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Filial", code: "FIL", cnpj: CNPJ_VALIDO_B });
  const byMaskedCnpj = await s.svc.list(ctx, { search: "345.678" });
  assert.equal(byMaskedCnpj.total, 1);
  assert.equal(byMaskedCnpj.items[0]?.code, "FIL");
  const byName = await s.svc.list(ctx, { search: "matriz" });
  assert.equal(byName.total, 1);
});

test("B-LEG-M12-11b: PATCH público NÃO aceita forjar logoAttachmentId (campo interno das rotas de logo)", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Sem logo", code: "SLG" });
  const updated = await s.svc.update(ctx, branch.id, { logoAttachmentId: randomUUID() } as never);
  assert.equal(updated.logoAttachmentId, null);
});

test("B-LEG-M12-11b: upload de logo PNG vincula o anexo; download devolve os bytes; substituição faz soft-delete do anterior", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Com logo", code: "CLG" });
  const first = await s.svc.uploadLogo(ctx, branch.id, logoUpload(PNG_BYTES, "logo.png", "image/png"));
  assert.equal(first.attachment.entityType, "branch");
  assert.equal(first.attachment.entityId, branch.id);
  assert.equal(first.attachment.status, "stored");
  assert.equal(first.branch.logoAttachmentId, first.attachment.id);

  const download = await s.svc.getLogoDownload(ctx, branch.id);
  assert.equal(download.mimeType, "image/png");
  assert.deepEqual(Buffer.isBuffer(download.body) ? download.body : Buffer.from(await streamToBuffer(download.body)), PNG_BYTES);

  const second = await s.svc.uploadLogo(ctx, branch.id, logoUpload(JPEG_BYTES, "logo.jpg", "image/jpeg"));
  assert.notEqual(second.branch.logoAttachmentId, first.attachment.id);
  const listed = await s.listBranchAttachments(ctx, branch.id);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.id, second.attachment.id);
});

test("B-LEG-M12-11b: falha ao vincular substituição preserva os bytes antigos e remove o novo órfão", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Logo preservado", code: "LGP" });
  const first = await s.svc.uploadLogo(ctx, branch.id, logoUpload(PNG_BYTES, "anterior.png", "image/png"));
  const repository = (s.svc as unknown as { repository: { update: (...args: never[]) => Promise<unknown> } }).repository;
  const originalUpdate = repository.update.bind(repository);
  repository.update = async () => {
    throw new Error("falha tardia sintética ao vincular logo");
  };

  try {
    await assert.rejects(
      () => s.svc.uploadLogo(ctx, branch.id, logoUpload(JPEG_BYTES, "novo.jpg", "image/jpeg")),
      /falha tardia sintética/,
    );
  } finally {
    repository.update = originalUpdate;
  }

  const current = await s.svc.get(ctx, branch.id);
  assert.equal(current.logoAttachmentId, first.attachment.id);
  const download = await s.svc.getLogoDownload(ctx, branch.id);
  assert.deepEqual(Buffer.isBuffer(download.body) ? download.body : Buffer.from(await streamToBuffer(download.body)), PNG_BYTES);
  const listed = await s.listBranchAttachments(ctx, branch.id);
  assert.deepEqual(listed.map((attachment) => attachment.id), [first.attachment.id]);
});

test("B-LEG-M12-11b: retorno nulo ao vincular substituição preserva logo antigo e não deixa anexo órfão", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Logo preservado nulo", code: "LGN" });
  const first = await s.svc.uploadLogo(ctx, branch.id, logoUpload(PNG_BYTES, "anterior.png", "image/png"));
  const repository = (s.svc as unknown as { repository: { update: (...args: never[]) => Promise<unknown> } }).repository;
  const originalUpdate = repository.update.bind(repository);
  repository.update = async () => undefined;

  try {
    await assert.rejects(
      () => s.svc.uploadLogo(ctx, branch.id, logoUpload(JPEG_BYTES, "novo.jpg", "image/jpeg")),
      (error: unknown) => error instanceof s.BranchError && error.statusCode === 404,
    );
  } finally {
    repository.update = originalUpdate;
  }

  const current = await s.svc.get(ctx, branch.id);
  assert.equal(current.logoAttachmentId, first.attachment.id);
  const listed = await s.listBranchAttachments(ctx, branch.id);
  assert.deepEqual(listed.map((attachment) => attachment.id), [first.attachment.id]);
});

test("B-LEG-M12-11b: falha ao limpar vínculo na remoção preserva logo e bytes antigos", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Remoção atômica", code: "RMA" });
  const first = await s.svc.uploadLogo(ctx, branch.id, logoUpload(PNG_BYTES, "anterior.png", "image/png"));
  const repository = (s.svc as unknown as { repository: { update: (...args: never[]) => Promise<unknown> } }).repository;
  const originalUpdate = repository.update.bind(repository);
  repository.update = async () => {
    throw new Error("falha tardia sintética ao limpar vínculo");
  };

  try {
    await assert.rejects(() => s.svc.removeLogo(ctx, branch.id), /falha tardia sintética/);
  } finally {
    repository.update = originalUpdate;
  }

  const current = await s.svc.get(ctx, branch.id);
  assert.equal(current.logoAttachmentId, first.attachment.id);
  const download = await s.svc.getLogoDownload(ctx, branch.id);
  assert.deepEqual(Buffer.isBuffer(download.body) ? download.body : Buffer.from(await streamToBuffer(download.body)), PNG_BYTES);
});

// Emenda E-M12-11b-A2-A3 item 3' (dono, 03/12): SVG passou a ser aceito; o SVG_BYTES da fixture tem <script>, então
// continua recusado — agora pelo motivo certo (logo_unsafe_svg), não por tipo. O SVG limpo é coberto em
// tests/leg-m12-11b-logo-svg.test.ts.
test("B-LEG-M12-11b: logo acima de 1 MB → 413; PDF → 415; SVG com script → 415 logo_unsafe_svg", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Limites", code: "LMT" });
  const oversized = Buffer.concat([PNG_BYTES, Buffer.alloc(1024 * 1024 + 1 - PNG_BYTES.length)]);
  await assert.rejects(
    () => s.svc.uploadLogo(ctx, branch.id, logoUpload(oversized, "grande.png", "image/png")),
    (error: unknown) => error instanceof s.BranchError && error.statusCode === 413 && error.reason === "logo_too_large",
  );
  await assert.rejects(
    () => s.svc.uploadLogo(ctx, branch.id, logoUpload(PDF_BYTES, "logo.pdf", "application/pdf")),
    (error: unknown) => error instanceof s.BranchError && error.statusCode === 415 && error.reason === "logo_unsupported_type",
  );
  await assert.rejects(
    () => s.svc.uploadLogo(ctx, branch.id, logoUpload(SVG_BYTES, "logo.svg", "image/svg+xml")),
    (error: unknown) => error instanceof s.BranchError && error.statusCode === 415 && error.reason === "logo_unsafe_svg",
  );
  const intact = await s.svc.get(ctx, branch.id);
  assert.equal(intact.logoAttachmentId, null);
});

test("B-LEG-M12-11b: bytes que mentem o tipo (HTML declarado como PNG) morrem no gate único", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Mentirosa", code: "MTS" });
  await assert.rejects(
    () => s.svc.uploadLogo(ctx, branch.id, logoUpload(PNG_BYTES, "logo.png", "text/html")),
    (error: unknown) => typeof error === "object" && error !== null && (error as { statusCode?: number }).statusCode === 415,
  );
});

test("B-LEG-M12-11b: remoção de logo limpa o vínculo; sem logo, download e remoção → 404", async () => {
  const s = await setupServices();
  const ctx = actor();
  const branch = await s.svc.create(ctx, { ...FILIAL_COMPLETA, name: "Remove", code: "RMV" });
  await assert.rejects(
    () => s.svc.getLogoDownload(ctx, branch.id),
    (error: unknown) => error instanceof s.BranchError && error.statusCode === 404 && error.reason === "logo_not_found",
  );
  await s.svc.uploadLogo(ctx, branch.id, logoUpload(PNG_BYTES, "logo.png", "image/png"));
  const removed = await s.svc.removeLogo(ctx, branch.id);
  assert.equal(removed.logoAttachmentId, null);
  const listed = await s.listBranchAttachments(ctx, branch.id);
  assert.equal(listed.length, 0);
  await assert.rejects(
    () => s.svc.removeLogo(ctx, branch.id),
    (error: unknown) => error instanceof s.BranchError && error.statusCode === 404 && error.reason === "logo_not_found",
  );
});

test("B-LEG-M12-11b: isolamento — logo de filial de outro tenant → 404; sem branches:update → 403", async () => {
  const s = await setupServices();
  const owner = actor();
  const branch = await s.svc.create(owner, { ...FILIAL_COMPLETA, name: "Do dono", code: "DON" });
  await assert.rejects(
    () => s.svc.uploadLogo(actor(), branch.id, logoUpload(PNG_BYTES, "logo.png", "image/png")),
    (error: unknown) => error instanceof s.BranchError && error.statusCode === 404,
  );
  const readOnly = actor(owner.tenantId, ["branches:read"]);
  await assert.rejects(
    () => s.svc.uploadLogo(readOnly, branch.id, logoUpload(PNG_BYTES, "logo.png", "image/png")),
    (error: unknown) => typeof error === "object" && error !== null && (error as { statusCode?: number }).statusCode === 403,
  );
});

async function streamToBuffer(stream: AsyncIterable<Buffer> | NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------- rotas HTTP (app completo em memória)

test("B-LEG-M12-11b: contrato HTTP do logo — upload 200, prévia 200 (bytes), sem permissão 403, sem logo 404, remoção 200 com DTO", async () => {
  await withBranchApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/branches", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...FILIAL_COMPLETA, name: "Matriz", code: "MTZ", cnpj: CNPJ_VALIDO_A, companyEmail: "contato@filial.example" },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.cnpj, "11222333000181");
    assert.equal(created.body.data.companyEmail, "contato@filial.example");
    assert.equal(created.body.data.logoAttachmentId, null);
    const branchId = created.body.data.id as string;

    const noLogo = await fetch(`${baseUrl}/api/v1/branches/${branchId}/logo`, { headers: authHeaders(seed.tenantA, seed.managerA, "manager") });
    assert.equal(noLogo.status, 404);

    const upload = await postLogo(baseUrl, branchId, authHeaders(seed.tenantA, seed.managerA, "manager"), PNG_BYTES, "logo.png", "image/png");
    assert.equal(upload.status, 200);
    const attachmentId = upload.body.data.logoAttachmentId as string;
    assert.ok(attachmentId, "logoAttachmentId deveria vir no DTO");

    const preview = await fetch(`${baseUrl}/api/v1/branches/${branchId}/logo`, { headers: authHeaders(seed.tenantA, seed.managerA, "manager") });
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get("content-type") ?? "", /image\/png/);
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), PNG_BYTES);

    const forbidden = await postLogo(baseUrl, branchId, authHeaders(seed.tenantA, seed.operatorA, "operator"), PNG_BYTES, "logo.png", "image/png");
    assert.equal(forbidden.status, 403);

    const crossTenant = await fetch(`${baseUrl}/api/v1/branches/${branchId}/logo`, { headers: authHeaders(seed.tenantB, seed.managerB, "manager") });
    assert.equal(crossTenant.status, 404);

    const notMultipart = await requestJson(baseUrl, `/api/v1/branches/${branchId}/logo`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: {},
    });
    assert.equal(notMultipart.status, 400);
    assert.equal(notMultipart.body.error.reason, "multipart_required");

    const removed = await requestJson(baseUrl, `/api/v1/branches/${branchId}/logo`, {
      method: "DELETE",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(removed.status, 200);
    // O DTO volta com a filial já sem logo — o front sincroniza o estado com o servidor.
    assert.equal(removed.body.data.id, branchId);
    assert.equal(removed.body.data.logoAttachmentId, null);
    const afterRemove = await fetch(`${baseUrl}/api/v1/branches/${branchId}/logo`, { headers: authHeaders(seed.tenantA, seed.managerA, "manager") });
    assert.equal(afterRemove.status, 404);
  });
});

test("B-LEG-M12-11b: contrato HTTP — PATCH com CNPJ inválido → 400; lista expõe cnpj/companyEmail/logoAttachmentId", async () => {
  await withBranchApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.managerA, "manager");
    const created = await requestJson(baseUrl, "/api/v1/branches", { method: "POST", headers, body: { ...FILIAL_COMPLETA, name: "Filial", code: "FIL" } });
    const branchId = created.body.data.id as string;
    const invalid = await requestJson(baseUrl, `/api/v1/branches/${branchId}`, { method: "PATCH", headers, body: { cnpj: CNPJ_DV_ERRADO } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_field");
    const valid = await requestJson(baseUrl, `/api/v1/branches/${branchId}`, { method: "PATCH", headers, body: { cnpj: CNPJ_VALIDO_B } });
    assert.equal(valid.status, 200);
    assert.equal(valid.body.data.cnpj, "12345678000195");
    const listed = await requestJson(baseUrl, "/api/v1/branches?search=12345678000195", { headers });
    assert.equal(listed.body.items.length, 1);
    assert.equal(listed.body.items[0].cnpj, "12345678000195");
    assert.equal(listed.body.items[0].logoAttachmentId, null);
    assert.equal(listed.body.items[0].tenantId, undefined);
  });
});

type Seed = { tenantA: Tenant; tenantB: Tenant; managerA: User; managerB: User; operatorA: User };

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
  const tenantB = core.createTenant({ name: "Organizacao B", modules: ["dashboard"] });
  const managerA = core.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.com", roles: ["manager"] });
  const managerB = core.createUser({ tenantId: tenantB.id, name: "Gestor B", email: "gestor-b@example.com", roles: ["manager"] });
  const operatorA = core.createUser({ tenantId: tenantA.id, name: "Operador A", email: "operador-a@example.com", roles: ["operator"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const baseUrl = await getBaseUrl(server);
  try {
    await callback({ baseUrl, seed: { tenantA, tenantB, managerA, managerB, operatorA } });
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
