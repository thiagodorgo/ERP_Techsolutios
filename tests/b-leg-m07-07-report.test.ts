import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Jimp } from "jimp";
import { renderFiscalDocumentReport } from "../src/modules/fiscal/fiscal-document-report.js";

const encoded = (value: string) => `<${Buffer.from(value, "latin1").toString("hex")}>`;

test("T-IMP2 PDF A4 repete o cabeçalho e a marca, conserva as 100 linhas e imprime o total uma vez", async () => {
  const image = new Jimp({ width: 2, height: 3, color: 0x334455ff });
  const jpeg = await image.getBuffer("image/jpeg");
  const data: Parameters<typeof renderFiscalDocumentReport>[0] = {
    filters: { status: "CONFIRMED", issued_from: "2026-12-01T03:00:00Z", issued_to: "2026-12-03T02:59:59Z" },
    generated_at: "2026-12-03T13:00:00Z",
    total_items: 100,
    total_amount_cents: 12_345,
    items: Array.from({ length: 100 }, (_, index) => ({
      id: String(index), documentType: "NFSE", processId: "process", chargeId: "charge", yardId: "yard",
      status: "CONFIRMED", isStuck: false, totalAmount: "1.00", currency: "BRL", recipientRole: "OWNER",
      number: `NF-${String(index).padStart(3, "0")}`, issuedAt: "2026-12-01T13:00:00Z",
      plate: "TSQ1A00", partyName: "T. E.", amount_cents: 100,
    })),
  };
  const pdf = renderFiscalDocumentReport(data, { bytes: jpeg, width: image.width, height: image.height }).toString("ascii");
  const pageCount = [...pdf.matchAll(/\/Type \/Page\b/g)].length;
  assert.ok(pageCount > 1);
  assert.equal([...pdf.matchAll(/\/Logo Do/g)].length, pageCount);
  assert.match(pdf, /\/Subtype \/Image \/Width 2 \/Height 3/);
  assert.ok(pdf.includes(jpeg.toString("hex") + ">"));
  assert.equal(pdf.split(encoded("Período: 01/12/2026 a 02/12/2026")).length - 1, pageCount);
  for (const row of data.items) assert.equal(pdf.split(encoded(row.number!)).length - 1, 1, row.number!);
  assert.equal(pdf.split(encoded("Valor total")).length - 1, 1);
  assert.ok(pdf.includes(encoded("R$ 123,45")), "o PDF usa o total do servidor");
});

test("T-IMP2 A6/A9: PDF com pátio filtrado e zero notas incorpora a marca PNG cadastrada", async (t) => {
  const { env } = await import("../src/config/env.js");
  const { resetChecklistStorageProviderForTests } = await import("../src/modules/checklists/storage/checklist-storage.factory.js");
  const previousStorageDir = env.CHECKLIST_STORAGE_LOCAL_DIR;
  const previousStorageProvider = env.CHECKLIST_STORAGE_PROVIDER;
  env.CHECKLIST_STORAGE_LOCAL_DIR = join(tmpdir(), "fiscal-report-logos");
  env.CHECKLIST_STORAGE_PROVIDER = "local";
  resetChecklistStorageProviderForTests();
  t.after(() => {
    env.CHECKLIST_STORAGE_LOCAL_DIR = previousStorageDir;
    env.CHECKLIST_STORAGE_PROVIDER = previousStorageProvider;
    resetChecklistStorageProviderForTests();
  });

  const [{ randomUUID }, { FiscalDocumentController }, { FiscalDocumentService }, branches, attachments, { ROLE_PERMISSIONS }, { FILIAL_COMPLETA }, { uploadFile }] = await Promise.all([
    import("node:crypto"),
    import("../src/modules/fiscal/fiscal-document.controller.js"),
    import("../src/modules/fiscal/fiscal-document.service.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/core-saas/permissions/catalog.js"),
    import("./helpers/filial-completa.js"),
    import("./helpers/upload-fixtures.js"),
  ]);
  t.after(() => {
    branches.resetBranchRuntimeForTests();
    attachments.resetAttachmentRuntimeForTests();
  });
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"] as const, permissions: ROLE_PERMISSIONS.manager };
  const yardId = randomUUID();
  const branchService = branches.createMemoryBranchService();
  const branch = await branchService.create(actor, { ...FILIAL_COMPLETA, name: "Filial do relatório", code: "DFE" });
  branches.getMemoryBranchRepositoryForTests().registerYardForTests(actor.tenantId, yardId, branch.id);
  const image = new Jimp({ width: 2, height: 3, color: 0x335577ff });
  await branchService.uploadLogo(actor, branch.id, {
    entityType: "branch", entityId: branch.id, file: uploadFile(await image.getBuffer("image/png"), "marca.png", "image/png"),
  });
  const service = new FiscalDocumentService(
    { listPaginated: async () => ({ items: [], pagination: { totalItems: 0 }, totalAmountCents: 0 }) } as never,
    {} as never, {} as never,
    { resolveAccessScope: async () => ({ organizationWide: false, yardIds: new Set([yardId]) }) } as never,
  );
  const controller = new FiscalDocumentController(async () => service);
  for (const query of [{ yard_id: yardId }, { yardId: yardId.toUpperCase() }]) {
    const request = { query, tenantContext: actor } as unknown as import("express").Request;
    const report = await controller.report(request, "pdf");
    assert.equal(report.status, 200);
    assert.equal(report.data.total_items, 0);
    assert.deepEqual(report.data.items, []);
    assert.ok(report.file);
    const pdf = report.file.body.toString("ascii");
    assert.ok(pdf.includes("/Logo Do"), "a marca precisa aparecer mesmo com zero notas");
    assert.match(pdf, /\/Subtype \/Image \/Width 2 \/Height 3/);
  }
});
