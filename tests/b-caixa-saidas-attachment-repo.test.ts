import assert from "node:assert/strict";
import test from "node:test";
import { PrismaAttachmentRepository } from "../src/modules/attachments/attachment-prisma.repository.js";
import { AttachmentService } from "../src/modules/attachments/attachment.service.js";
import { PDF_BYTES, uploadFile } from "./helpers/upload-fixtures.js";

const tenant = "9a1a2a3a-1111-4111-8111-111111111111";
const entity = "9a1a2a3a-2222-4222-8222-222222222222";
const id = "9a1a2a3a-3333-4333-8333-333333333333";
const input = { tenantId: tenant, entityType: "financial_cash_session", entityId: entity, fileUrl: "fixture", uploadedBy: id };
const record = { id, tenant_id: tenant, entity_type: "financial_cash_session", entity_id: entity, file_url: "fixture", metadata: {}, status: "stored", uploaded_at: new Date(), created_at: new Date(), deleted_at: null };
function repository(options: { closed?: boolean; linked?: boolean } = {}) {
  const calls: string[] = [];
  const client = {
    $queryRaw: async (parts: TemplateStringsArray) => {
      const sql = parts.join("?");
      if (sql.includes("attachment_live_reference")) {
        calls.push("linked");
        return [{ reason: options.linked ? "attachment_retained_by_cash_out" : null }];
      }
      assert.match(sql, /FOR UPDATE/);
      if (sql.includes("financial_cash_sessions")) { calls.push("session-lock"); return options.closed ? [] : [{ id: entity }]; }
      if (sql.includes("attachments")) { calls.push("receipt-lock"); return [record]; }
      throw new Error(`unexpected SQL: ${sql}`);
    },
    // A exclusão lógica é um UPDATE só, que reconfere na própria linha se o anexo ainda pode sair.
    $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join("?");
      assert.match(sql, /UPDATE attachments SET purge_requested_at = \?\s+WHERE tenant_id = \?::uuid AND id = \?::uuid AND deleted_at IS NULL AND purge_requested_at IS NULL/);
      assert.deepEqual(values.slice(1, 3), [tenant, id]);
      calls.push("delete");
      return 1;
    },
    attachment: {
      create: async () => { calls.push("create"); return record; },
      findFirst: async () => { calls.push("read"); return record; },
    },
  };
  return { repo: new PrismaAttachmentRepository(client as never), calls };
}

test("insert de comprovante serializa com fechamento e recusa sessão fechada", async () => {
  const open = repository();
  await open.repo.createAttachment(input);
  assert.deepEqual(open.calls, ["session-lock", "create"]);
  const closed = repository({ closed: true });
  await assert.rejects(closed.repo.createAttachment(input), (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 409 && (e as { reason?: string }).reason === "cash_session_closed");
  assert.deepEqual(closed.calls, ["session-lock"]);
});

test("descarte serializa com pagamento e nunca apaga comprovante vinculado", async () => {
  const linked = repository({ linked: true });
  await assert.rejects(linked.repo.requestPurge(tenant, id), (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 409 && (e as { reason?: string }).reason === "attachment_retained_by_cash_out");
  assert.deepEqual(linked.calls, ["read", "receipt-lock", "linked"]);
  const unused = repository();
  await unused.repo.requestPurge(tenant, id);
  assert.deepEqual(unused.calls, ["read", "receipt-lock", "linked", "delete"]);
});

test("anexo de saída exige imagem antes do armazenamento", async () => {
  const descriptor = { permRead: "charging:settle", permCreate: "charging:settle", permUpdate: "charging:settle", get: async () => ({ id: entity }) } as const;
  const resolver = { descriptorFor: () => descriptor, entityTypes: () => ["financial_cash_session"] };
  const service = new AttachmentService({} as never, resolver);
  const actor = { tenantId: tenant, userId: id, roles: [], permissions: ["charging:settle"] } as const;
  await assert.rejects(service.createUploadedAttachment(actor, "financial_cash_session", entity, { entityType: "financial_cash_session", entityId: entity, file: uploadFile(PDF_BYTES, "comprovante.pdf", "application/pdf") }), (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 415 && (e as { reason?: string }).reason === "cash_out_image_required");
});
