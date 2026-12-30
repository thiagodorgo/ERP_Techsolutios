import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import * as service from "../src/modules/work-orders/attachments.service";
import { AttachmentRow } from "../src/modules/work-orders/components/tabs/AttachmentsTab";

const ctx = { tenantId: "org-test", token: "test-token" };
test("APP-PDF-WEB: une anexos e evidências e baixa PDF pela rota protegida", async () => {
  const original = globalThis.fetch;
  const requests: { url: string; authorization: string | null }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    if (url.endsWith("/download")) return new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
    if (url.endsWith("/evidences")) return Response.json({ data: { items: [
      { id: "pdf-1", workOrderId: "wo-1", createdByName: "Equipe", createdAt: "2026-12-30T12:00:00Z", file: { status: "stored", mimeType: "application/pdf", sizeBytes: 80 } },
      { id: "pending", workOrderId: "wo-1", file: { status: "pending", mimeType: null } },
      { id: "note", workOrderId: "wo-1", file: null },
    ] } });
    return Response.json({ items: [{ id: "att-1", workOrderId: "wo-1", fileName: "anexo.png", status: "stored" }] });
  };
  try {
    const result = await service.listWorkOrderFiles(ctx, "wo-1");
    assert.equal(result.items.length, 3);
    const pdf = result.items.find((item) => item.id === "pdf-1")!;
    assert.equal(pdf.source, "evidence");
    assert.equal(pdf.mimeType, "application/pdf");
    assert.match(pdf.fileName, /\.pdf$/);
    const html = renderToString(<table><tbody><AttachmentRow attachment={pdf} canDelete busy={false} onDownload={() => {}} onDelete={() => {}} /></tbody></table>);
    assert.match(html, /Baixar arquivo/);
    assert.doesNotMatch(html, /Excluir arquivo/);
    assert.equal(result.items.find((item) => item.id === "pending")?.status, "pending_review");
    await service.downloadAttachment(ctx, "wo-1", pdf.id, pdf.fileName, pdf.source);
    assert.ok(requests.some((r) => r.url.endsWith("/work-orders/wo-1/evidences/pdf-1/download")));
    assert.ok(requests.every((r) => r.authorization === "Bearer test-token"));
  } finally { globalThis.fetch = original; }
});
