import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { acceptedText } from "../src/modules/finance/fiscal-documents/components/NfseIssueForm";
import { adaptFiscalDocument, adaptFiscalDocumentsPage, adaptFiscalProcessSummaries, FiscalContractError } from "../src/modules/finance/fiscal-documents/fiscal-documents.adapter";
import { canIssueNfse, canReadFiscalDocuments, formatBrl, situationOf } from "../src/modules/finance/fiscal-documents/fiscal-documents.labels";
import { fiscalDocumentsPath } from "../src/modules/finance/fiscal-documents/fiscal-documents.service";
import { buildNfseRows, type NfseChargeLine } from "../src/modules/finance/fiscal-documents/nfse-process-rows";
import { fiscalIndicatorOf } from "../src/modules/finance/fiscal-documents/useFiscalProcessSummaries";

// B-NFSE-TELA (F2–F4) — regras puras da tela de documentos fiscais: as chaves de acesso (CA-03), o contrato de dinheiro
// e a allowlist (CA-02/CA-04), e a regra de que uma emissão recusada ou só aceita nunca aparece como emitida (CA-06).

const set = (...keys: string[]) => ({ has: (key: string) => keys.includes(key) });

const SERVER_DOC = {
  id: "doc-1",
  processId: "proc-1",
  chargeId: "chg-1",
  yardId: "yard-1",
  documentType: "NFSE",
  status: "PROCESSING",
  isStuck: false,
  totalAmount: "150.00",
  currency: "BRL",
  recipientRole: "OWNER",
  number: null,
  issuedAt: "2026-12-19T12:00:00.000Z",
};

test("[CA-03] ler exige fiscal_documents:read; emitir exige a ação E a tela", () => {
  assert.equal(canReadFiscalDocuments(set("fiscal_documents:read")), true);
  assert.equal(canReadFiscalDocuments(set("fiscal_documents:issue")), false);
  assert.equal(canIssueNfse(set("fiscal_documents:issue", "screen:patios:processo:nfse")), true);
  assert.equal(canIssueNfse(set("fiscal_documents:issue")), false, "sem a tela, não emite");
  assert.equal(canIssueNfse(set("screen:patios:processo:nfse")), false, "sem a ação, não emite");
  assert.equal(canIssueNfse(set()), false);
});

test("[CA-03] a rota canônica exige a leitura e a chave da tela, e a antiga só redireciona", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/finance\/documentos-fiscais"[\s\S]{0,300}<PermissionGuard permissions=\{\["fiscal_documents:read"\]\}>\s*<PermissionGuard permissions=\{\["screen:finance\.fiscalDocuments"\]\}>/);
  assert.match(app, /path="\/finance\/invoices"[\s\S]{0,120}<Navigate to="\/finance\/documentos-fiscais" replace \/>/);
});

test("[CA-02] dinheiro só como string decimal canônica: número cru é contrato quebrado", () => {
  assert.equal(adaptFiscalDocument(SERVER_DOC).totalAmount, "150.00");
  assert.throws(() => adaptFiscalDocument({ ...SERVER_DOC, totalAmount: 150 }), FiscalContractError);
  assert.throws(() => adaptFiscalDocument({ ...SERVER_DOC, totalAmount: "150.5" }), FiscalContractError);
  assert.equal(formatBrl("1234567.89"), "R$ 1.234.567,89");
  assert.equal(formatBrl("0.10"), "R$ 0,10");
  const page = adaptFiscalDocumentsPage({ data: { items: [SERVER_DOC], summary: { total: 1, byStatus: { PROCESSING: 1 }, stuck: 0, totalAmount: "150.00" }, pagination: { page: 1, pageSize: 25, totalItems: 1, totalPages: 1 } } });
  assert.equal(page.summary.totalAmount, "150.00", "o total vem do servidor");
  assert.throws(() => adaptFiscalDocumentsPage({ data: { items: [], summary: { total: 0, byStatus: {}, stuck: 0, totalAmount: 0 }, pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 1 } } }), FiscalContractError);
});

test("[CA-04] campo fora da allowlist não entra na tela", () => {
  const adapted = adaptFiscalDocument({ ...SERVER_DOC, tenantId: "org-x", providerPayload: "<xml/>", storageKey: "s3://x", token: "t" }) as Record<string, unknown>;
  assert.deepEqual(Object.keys(adapted).sort(), ["chargeId", "currency", "documentType", "id", "isStuck", "issuedAt", "number", "partyName", "plate", "processId", "recipientRole", "status", "totalAmount", "yardId"]);
  for (const forbidden of ["tenantId", "providerPayload", "storageKey", "token"]) assert.equal(forbidden in adapted, false, forbidden);
});

test("[CA-06] 'parada na prefeitura' só quando o servidor diz; aceita ≠ emitida; recusada nunca vira emitida", () => {
  assert.equal(situationOf({ status: "PROCESSING", isStuck: false }), "PROCESSING");
  assert.equal(situationOf({ status: "PROCESSING", isStuck: true }), "STUCK");
  assert.equal(situationOf({ status: "REJECTED", isStuck: true }), "REJECTED");
  for (const status of ["DRAFT", "PROCESSING", "UNKNOWN", "REJECTED"] as const) assert.doesNotMatch(acceptedText(status), /emitida/i, status);
  assert.match(acceptedText("CONFIRMED"), /emitida/);

  const line = (id: string, amount: string, settledAt: string | null = "2026-12-19T10:00:00.000Z"): NfseChargeLine => ({ id, kindLabel: "Diária", description: null, serviceCatalogName: null, periodSeq: null, totalAmount: amount, settledAt });
  const rejected = adaptFiscalDocument({ ...SERVER_DOC, id: "doc-r", chargeId: "chg-r", status: "REJECTED" });
  const rows = buildNfseRows([line("chg-r", "90.00"), line("chg-new", "40.00"), line("chg-zero", "0.00"), line("chg-open", "30.00", null)], [rejected], true);
  const by = Object.fromEntries(rows.map((row) => [row.chargeId, row]));
  assert.equal(by["chg-r"]!.situation, "REJECTED");
  assert.equal(by["chg-r"]!.issuable, true, "recusada pode ser pedida de novo");
  assert.equal(by["chg-new"]!.situation, "TO_ISSUE");
  assert.equal(by["chg-zero"]!.situation, "NONE");
  assert.equal(by["chg-open"]!.situation, "WAITING");
  const notReleased = buildNfseRows([line("chg-new", "40.00")], [], false);
  assert.equal(notReleased[0]!.situation, "WAITING", "antes da liberação, nada a emitir");
  assert.equal(notReleased[0]!.issuable, false);
});

test("[F3] o filtro por processo vai ao servidor; o indicador da lista de processos não inventa", () => {
  assert.equal(fiscalDocumentsPath({ page: 1, pageSize: 500, processId: "proc-1" }), "/fiscal/documents?page=1&pageSize=100&processId=proc-1");
  const summaries = adaptFiscalProcessSummaries({ data: [{ processId: "p1", documentTypes: ["NFSE"], canOpen: true }, { processId: "p2", documentTypes: ["NFSE"], canOpen: false }, { processId: "p3", documentTypes: ["CTE"], canOpen: true }] });
  assert.deepEqual(summaries.map(fiscalIndicatorOf), ["available", "in_progress", "none"]);
  assert.equal(fiscalIndicatorOf(undefined), "none");
});
