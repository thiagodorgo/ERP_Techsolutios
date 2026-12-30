import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createPortalApp } from "../src/portal-app.js";
import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import { resetAttachmentScannerForTests } from "../src/modules/attachments/attachment.storage.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { InMemoryAuthorityCustodyDocumentScopeRepository } from "../src/modules/authority/authority-custody-document.repository.js";
import { AuthorityCustodyDocumentService } from "../src/modules/authority/authority-custody-document.service.js";
import { InMemoryPortalAccessLogRepository, AntiAbuse, signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { PDF_BYTES } from "./helpers/upload-fixtures.js";

const SESSION_SECRET = "authority-documents-session-secret";
const LOG_SECRET = "authority-documents-log-secret";

function antiAbuse(): AntiAbuse {
  return new AntiAbuse({
    ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
    plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
    readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
    baseDifficulty: 2,
    maxDifficulty: 4,
    failuresPerStep: 1,
    failureWindowMs: 60_000,
  });
}

function buildHarness(tenantId: string, attachments = new InMemoryAttachmentRepository()) {
  const credentials = new Map<string, string>();
  const grants = new Set<string>();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const service = new AuthorityCustodyDocumentService({
    currentProcessAccess: async () => true,
    tenantId,
    credentials: {
      findById: async (requestedTenant, credentialId) => {
        const status = credentials.get(`${requestedTenant}:${credentialId}`);
        return status ? { status, authorityUnitId: null, authorityName: "Autoridade de teste" } : undefined;
      },
    },
    scope: {
      hasProcessAccess: async (requestedTenant, credentialId, processId) =>
        grants.has(`${requestedTenant}:${credentialId}:${processId}`),
    },
    attachments,
    accessLog,
    antiAbuse: antiAbuse(),
    logSecret: LOG_SECRET,
    sessionSecret: SESSION_SECRET,
    minLatencyMs: 0,
  });
  return { service, credentials, grants, accessLog, attachments };
}

async function tokenFor(credentialId: string): Promise<string> {
  return signAuthoritySession({ credentialId }, { secret: SESSION_SECRET });
}

async function withApp(service: AuthorityCustodyDocumentService, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const router = createAuthorityPortalRouter(undefined, undefined, undefined, () => Promise.resolve(service));
  const server = createPortalApp({ authorityRouter: router }).listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await closeServer(server);
  }
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function uploadBody(processId: string): FormData {
  const form = new FormData();
  form.set("file", new Blob([PDF_BYTES], { type: "application/pdf" }), "trv.pdf");
  form.set("document_type", "trv");
  form.set("description", "Termo de recolhimento");
  form.set("client_action_id", `portal-${processId}`);
  // Campos hostis são deliberadamente ignorados: tenant/credencial/escopo vêm da sessão e do binding.
  form.set("tenant_id", randomUUID());
  form.set("credentialId", randomUUID());
  form.set("uop", randomUUID());
  form.set("entity_id", randomUUID());
  form.set("entity_type", "work_order");
  return form;
}

test("B-LEG-M02-07A: multipart autenticado envia T.R.V., lista e baixa sem expor storage ou identidade interna", async () => {
  resetAttachmentScannerForTests();
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  const processId = randomUUID();
  const h = buildHarness(tenantId);
  h.credentials.set(`${tenantId}:${credentialId}`, "ACTIVE");
  h.grants.add(`${tenantId}:${credentialId}:${processId}`);
  const token = await tokenFor(credentialId);

  await withApp(h.service, async (baseUrl) => {
    const created = await fetch(`${baseUrl}/portal/v1/authority/custodies/${processId}/documents`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: uploadBody(processId),
    });
    assert.equal(created.status, 201);
    const createdText = await created.text();
    const createdBody = JSON.parse(createdText) as { data: { id: string; documentType: string } };
    assert.equal(createdBody.data.documentType, "trv");
    assert.doesNotMatch(createdText, /tenant|credential|storage|bucket|path|fileUrl|checksum/i);

    const listed = await fetch(`${baseUrl}/portal/v1/authority/custodies/${processId}/documents`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(listed.status, 200);
    const listText = await listed.text();
    const listBody = JSON.parse(listText) as { data: Array<{ id: string; documentType: string }> };
    assert.equal(listBody.data.length, 1);
    assert.equal(listBody.data[0].documentType, "trv");
    assert.doesNotMatch(listText, /tenant|credential|storage|bucket|fileUrl|checksum/i);

    const downloaded = await fetch(
      `${baseUrl}/portal/v1/authority/custodies/${processId}/documents/${createdBody.data.id}/download`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), PDF_BYTES);
  });

  const stored = await h.attachments.listAttachments(tenantId, "custody_document", processId);
  assert.equal(stored.length, 1, "entity_id e entity_type hostis do multipart foram ignorados");
  assert.equal(stored[0].uploadedBy, undefined, "credentialId não é persistido como usuário ERP fabricado");
  const auditJson = JSON.stringify(h.accessLog.readForTests());
  assert.doesNotMatch(auditJson, /storage|bucket|fileUrl|checksum|trv\.pdf/i);
  assert.ok(h.accessLog.readForTests().every((row) => row.queryFingerprint !== credentialId));
});

test("B-LEG-M02-07A: outra credencial/UOP, processo inexistente e outra organização recebem o mesmo 404", async () => {
  const sharedAttachments = new InMemoryAttachmentRepository();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantC = randomUUID();
  const processA = randomUUID();
  const credentialA = randomUUID();
  const credentialOtherUop = randomUUID();
  const credentialB = randomUUID();
  const hA = buildHarness(tenantA, sharedAttachments);
  const hB = buildHarness(tenantB, sharedAttachments);
  const hC = buildHarness(tenantC, sharedAttachments);
  hA.credentials.set(`${tenantA}:${credentialA}`, "ACTIVE");
  hA.credentials.set(`${tenantA}:${credentialOtherUop}`, "ACTIVE");
  hA.grants.add(`${tenantA}:${credentialA}:${processA}`);
  hB.credentials.set(`${tenantB}:${credentialB}`, "ACTIVE");
  const tokenOtherUop = await tokenFor(credentialOtherUop);
  const tokenB = await tokenFor(credentialB);
  const ghost = randomUUID();

  const [otherUop, nonexistent, otherTenant, thirdTenant] = await Promise.all([
    hA.service.list({ authorization: `Bearer ${tokenOtherUop}`, ip: "192.0.2.1", processId: processA }),
    hA.service.list({ authorization: `Bearer ${tokenOtherUop}`, ip: "192.0.2.2", processId: ghost }),
    hB.service.list({ authorization: `Bearer ${tokenB}`, ip: "192.0.2.3", processId: processA }),
    hC.service.list({ authorization: `Bearer ${tokenB}`, ip: "192.0.2.4", processId: processA }),
  ]);
  assert.equal(otherUop.kind, "not_found");
  assert.equal(nonexistent.kind, "not_found");
  assert.equal(otherTenant.kind, "not_found");
  assert.equal(thirdTenant.kind, "session_invalid", "credencial de B não existe no binding da organização C");
});

test("B-LEG-M02-07A: credencial revogada invalida JWE ainda válida", async () => {
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  const processId = randomUUID();
  const h = buildHarness(tenantId);
  h.credentials.set(`${tenantId}:${credentialId}`, "REVOKED");
  h.grants.add(`${tenantId}:${credentialId}:${processId}`);
  const result = await h.service.list({
    authorization: `Bearer ${await tokenFor(credentialId)}`,
    ip: "192.0.2.5",
    processId,
  });
  assert.equal(result.kind, "session_invalid");
});

test("B-LEG-M02-07A: sessão inválida ou fora do escopo é recusada antes de ler o multipart", async () => {
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  const processId = randomUUID();
  const h = buildHarness(tenantId);
  h.credentials.set(`${tenantId}:${credentialId}`, "ACTIVE");
  let multipartReads = 0;
  const loadUpload = async () => {
    multipartReads += 1;
    throw new Error("multipart não deveria ser lido");
  };
  const invalid = await h.service.upload({ ip: "192.0.2.6", processId, loadUpload });
  const outOfScope = await h.service.upload({
    authorization: `Bearer ${await tokenFor(credentialId)}`,
    ip: "192.0.2.7",
    processId,
    loadUpload,
  });
  assert.equal(invalid.kind, "session_invalid");
  assert.equal(outOfScope.kind, "not_found");
  assert.equal(multipartReads, 0);
});

test("B-LEG-M02-07A: repositório memory exige a cadeia credencial -> remoção -> OS -> custódia", async () => {
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  const otherCredential = randomUUID();
  const processId = randomUUID();
  const workOrderId = randomUUID();
  const removals = {
    readForTests: () => [{ tenantId, credentialId, workOrderId }],
  } as never;
  // Usa os repositórios reais; a linha anterior fornece apenas os dados da pessoa de teste.
  const { InMemoryAuthorityRemovalRepository } = await import("../src/modules/authority/authority-removal.repository.js");
  const { InMemoryWorkOrderRepository } = await import("../src/modules/work-orders/work-order.repository.js");
  const real = new InMemoryAuthorityRemovalRepository(new InMemoryWorkOrderRepository());
  const dados = (removals as unknown as { readForTests(): Array<Record<string, string>> }).readForTests()[0]!;
  const pedido = await real.createRemoval({
    ...dados, tenantId, plate: "ABC1D23", removalServiceCatalogId: randomUUID(), requestedAt: new Date(),
  } as Parameters<typeof real.createRemoval>[0]);
  const ordem = await real.acceptForTests(tenantId, pedido.requestId);
  const impound = {
    findProcessById: async (requestedTenant: string, requestedProcess: string) =>
      requestedTenant === tenantId && requestedProcess === processId ? { serviceOrderId: ordem } : undefined,
  } as never;
  const repository = new InMemoryAuthorityCustodyDocumentScopeRepository(real, impound);
  assert.equal(await repository.hasProcessAccess(tenantId, credentialId, processId), true);
  assert.equal(await repository.hasProcessAccess(tenantId, otherCredential, processId), false);
  assert.equal(await repository.hasProcessAccess(tenantId, credentialId, randomUUID()), false);
  assert.equal(await repository.hasProcessAccess(randomUUID(), credentialId, processId), false);
});
