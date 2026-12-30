import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { requestJson, suffix, withPostgresChecklistApi } from "./helpers/checklist-db-api.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";
import { PNG_BYTES } from "./helpers/upload-fixtures.js";

const connection = process.env.DATABASE_URL;

if (!connection) {
  test("APP-CIENCIA-DB exige PostgreSQL migrado", { skip: "DATABASE_URL ausente" });
} else {
  process.env.NODE_ENV = "test";
  process.env.CHECKLIST_STORAGE_PROVIDER = "local";
  process.env.CHECKLIST_STORAGE_LOCAL_DIR = mkdtempSync(path.join(os.tmpdir(), "app-ciencia-db-"));

  test("APP-CIENCIA-DB — índice integral e reenvio durável da assinatura pela rota", async () => {
    await withPostgresChecklistApi(connection, async ({ baseUrl, headers, client, tenantId }) => {
      const index = await client.$queryRaw<Array<{ indexdef: string }>>`
        SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
          AND tablename = 'checklist_attachments' AND indexname = 'checklist_ack_signature_client_key'
      `;
      assert.equal(index.length, 1);
      const expected = "CREATE UNIQUE INDEX checklist_ack_signature_client_key ON public.checklist_attachments USING btree (tenant_id, run_id, created_by, ((metadata ->> 'clientActionId'::text))) WHERE ((metadata ->> 'purpose'::text) = 'acknowledgement_signature'::text)";
      assert.equal(index[0]!.indexdef.replace(/\s+/g, " ").trim(), expected);
      const created = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
        method: "POST", headers,
        body: { name: `Ciência ${suffix()}`, type: "custom", schema: {}, components: [{ componentKey: "note", type: "observation", label: "Observação", required: false }] },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const componentId = created.body.data.components[0].id as string;
      const published = await requestJson(baseUrl, `/api/v1/tenant/checklists/${created.body.data.id}/publish`, {
        method: "POST", headers, body: { expectedUpdatedAt: created.body.data.updatedAt, applicability: regraSemEfeito() },
      });
      assert.equal(published.status, 200, JSON.stringify(published.body));
      const run = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", { method: "POST", headers, body: { checklistId: created.body.data.id } });
      assert.equal(run.status, 201, JSON.stringify(run.body));
      const runId = run.body.data.id as string;
      const divergence = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${runId}/divergence`, {
        method: "POST", headers, body: { observation: "Divergência conferida", componentId, fileUrl: "local://test-existing", metadata: {} },
      });
      assert.equal(divergence.status, 200, JSON.stringify(divergence.body));
      async function upload() {
        const form = new FormData();
        form.set("componentId", componentId);
        form.set("metadata", JSON.stringify({ clientActionId: "science-db-1", signerName: "Responsável de teste", signerRole: "Cliente" }));
        form.set("file", new Blob([PNG_BYTES], { type: "image/png" }), "ciencia.png");
        const response = await fetch(`${baseUrl}/api/v1/mobile/checklist-runs/${runId}/acknowledgement-signature`, { method: "POST", headers, body: form });
        return { status: response.status, body: await response.json() as { data: { id: string } } };
      }
      const first = await upload();
      const replay = await upload();
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.equal(replay.status, 201, JSON.stringify(replay.body));
      assert.equal(replay.body.data.id, first.body.data.id);
      const rows = await client.checklistAttachment.findMany({ where: { tenant_id: tenantId, run_id: runId, id: first.body.data.id } });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.mime_type, "image/png");
    });
  });
}
