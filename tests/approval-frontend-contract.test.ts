import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("frontend de OS expoe painel e comandos de approval com bloqueio por permissao", async () => {
  const [page, tab, service, panel] = await Promise.all([
    readFile("frontend/src/modules/work-orders/pages/WorkOrderDetailPage.tsx", "utf8"),
    readFile("frontend/src/modules/work-orders/components/tabs/GeneralInfoTab.tsx", "utf8"),
    readFile("frontend/src/modules/work-orders/approval.service.ts", "utf8"),
    readFile("frontend/src/modules/work-orders/pages/ApprovalDecisionPanel.tsx", "utf8"),
  ]);

  // Ω3F-1: o Hub da OS virou shell de abas; o painel de aprovação (ApprovalPanel) migrou INTEGRAL para
  // a aba "Informações gerais" (GeneralInfoTab), ligado ao service real de approval. O contrato (painel +
  // comandos + gating por permissão) segue intacto — só mudou de arquivo.
  assert.match(tab, /ApprovalPanel/);
  assert.match(tab, /<ApprovalDecisionPanel (?:key=\{approval\.id\} )?approval=\{approval\} canDecide=\{canDecide\} decision=\{decision\}/);
  assert.match(panel, /approveOperationalApproval/);
  // Sem permissão, o painel devolve antes de montar qualquer comando.
  const locked = panel.indexOf('if (approval.status !== "pending_approval" || !canDecide) {');
  assert.ok(locked >= 0);
  assert.match(panel.slice(locked), /^if [^\n]+\n\s+return /);
  const lockedEnd = panel.indexOf("\n  }", locked);
  assert.doesNotMatch(panel.slice(locked, lockedEnd), /<button|<Button|onClick/);
  assert.ok(panel.indexOf("onClick", panel.indexOf("export function ApprovalDecisionPanel")) > lockedEnd);
  assert.match(panel, /rejectOperationalApproval/);
  assert.match(panel, /Aprovar/);
  assert.match(panel, /Recusar/);
  // Bloqueio por permissão: a PÁGINA deriva `canDecide` da permissão dedicada (work_orders:approve / :cancel)
  // e injeta na aba, que só mostra os comandos para quem pode decidir.
  assert.match(page, /const canDecide = permissions\.includes\("work_orders:approve"\);/);
  assert.match(page, /canDecide/);
  assert.match(tab, /canDecide/);
  // Service consome os endpoints reais de approval.
  assert.match(service, /\/approvals\/pending\?work_order_id=/);
  assert.match(service, /\/approve/);
  assert.match(service, /\/reject/);
  // §2.8 — o cliente nunca deve carregar caminho/segredo de storage.
  for (const unsafe of ["storage_key", "local_path", "file_data", "base64"]) {
    assert.equal(service.includes(unsafe), false);
  }
});
