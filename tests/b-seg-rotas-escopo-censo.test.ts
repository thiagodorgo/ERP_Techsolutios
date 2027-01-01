// B-SEG-ROTAS-ESCOPO-PATIO (F3; decisão do dono `decisoes-dono.md:1140`, ideia 6) — censo de rotas por escopo.
// Toda rota montada declara PATIO (com prova no código), ORGANIZACAO (LEGADO só na base congelada, ou REVISADO com motivo)
// ou NA (PLATAFORMA, PUBLICA ou SESSAO_PROPRIA com motivo) em tests/fixtures/seg-rotas-escopo.json.
//
//   T-C01 · toda rota montada tem declaração, e toda declaração é de rota viva;
//   T-C02 · as 15 candidatas têm a classe fixada (11 PATIO, 4 ORGANIZACAO REVISADO);
//   T-C03 · forma por classe, prova PATIO no código, NA PLATAFORMA só em caminho de plataforma, 401/403 sem ator;
//   T-C04 · catraca: LEGADO só na base congelada, e a base com TETO_LEGADO entradas (só desce);
//   T-C05 · mutação: rota injetada zz-seg-sem-escopo sem declaração acende o censo;
//   T-C06 · o walk e o instantâneo san3-18 enumeram as mesmas rotas;
//   T-C07 · rotas sem ator fora de 401/403: só as da lista fechada, com status e reason medidos e sem dado no corpo.
//
// Um processo por arquivo: o registro de caminhos do walk é instalado por `subirApp` ANTES do import do app. Memória.
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after, before } from "node:test";

const TETO_LEGADO = 545;

const SEM_ATOR_FORA_401_403: ReadonlyArray<readonly [string, number, string]> = [];
const ANEXOS_SEM_ATOR = [
  ["DELETE /api/v1/attachments/:attachmentId", 401, "authentication_required"],
  ["GET /api/v1/attachments", 401, "authentication_required"],
  ["GET /api/v1/attachments/:attachmentId/download", 401, "authentication_required"],
  ["POST /api/v1/attachments", 401, "authentication_required"],
] as const;

const PATIO_PLANILHA = "src/modules/price-tables/yard-price-sheet.service.ts#canAccessScopedResource";
const PATIO_FISCAL = "src/modules/fiscal/fiscal.service.ts#canAccessScopedResource";
const PATIO_FILIAL = "src/modules/branches/branch.service.ts#canAccessScopedResource";
const CANDIDATAS_PATIO: Record<string, string> = {
  "GET /api/v1/price-tables/yard-sheets": PATIO_PLANILHA,
  "GET /api/v1/price-tables/yard-sheets/:sheetId": PATIO_PLANILHA,
  "GET /api/v1/price-tables/yard-sheets/:sheetId/items": PATIO_PLANILHA,
  "POST /api/v1/price-tables/yard-sheets": PATIO_PLANILHA,
  "POST /api/v1/price-tables/yard-sheets/:sheetId/items": PATIO_PLANILHA,
  "PATCH /api/v1/price-tables/yard-sheet-items/:itemId": PATIO_PLANILHA,
  "GET /api/v1/fiscal/configuration": PATIO_FISCAL,
};
const LEITURAS_FILIAL = ["GET /api/v1/branches", "GET /api/v1/branches/:branchId", "GET /api/v1/branches/:branchId/logo", "GET /api/v1/branches/logo-by-yard/:yardId"];
const ESCRITAS_FILIAL = ["POST /api/v1/branches", "PATCH /api/v1/branches/:branchId", "POST /api/v1/branches/:branchId/logo", "DELETE /api/v1/branches/:branchId/logo"];
const MOTIVO_FILIAL = "REVISADO: dado institucional da organização (D-DONO-0512-LOGO-TODOS-VEEM, D-DONO-0612-POR-ENQUANTO-UMA-API)";

type Declaracao = { readonly escopo: string; readonly prova?: string; readonly motivo?: string };
let censo: any;
let amb: any;
let walk: any;
let vivas: string[] = [];
let instantaneo: Record<string, Declaracao> = {};
let base: string[] = [];
let sondas: Record<string, { status: number; reason?: string }> = {};

before(async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  censo = await import("../scripts/seg-rotas-escopo-censo.mjs");
  const plat = await import("../scripts/plat-perm-censo.mjs");
  amb = await plat.subirApp();
  walk = await import("./helpers/route-walk.js");
  vivas = censo.chavesVivas(amb.percurso);
  instantaneo = censo.lerJson(censo.INSTANTANEO);
  base = censo.lerJson(censo.BASE_LEGADO);
  sondas = await censo.sondarSemAtor(amb, vivas);
});

after(async () => {
  await amb?.fechar();
});

const semSonda = (violacoes: string[]) => violacoes.filter((v) => !v.startsWith("sem-ator-fora-401-403 "));
const linhaSemAtor = ([rota, status, reason]: readonly [string, number, string]) => `sem-ator-fora-401-403 ${rota} ${status} ${reason}`;

test("SEG-ROTAS C01 · toda rota montada tem declaração de escopo, e toda declaração é de rota viva", () => {
  assert.ok(vivas.length >= 700, `rotas enumeradas: ${vivas.length}`);
  assert.deepEqual(vivas.filter((rota) => !Object.hasOwn(instantaneo, rota)), [], "rota viva sem declaração");
  assert.deepEqual(Object.keys(instantaneo).filter((rota) => !vivas.includes(rota)), [], "declaração de rota que não existe");
  assert.deepEqual(
    censo.conferirCenso(vivas, instantaneo, base).filter((v: string) => v.startsWith("sem-declaracao ") || v.startsWith("declaracao-morta ")),
    [],
  );
});

test("SEG-ROTAS C02 · as 15 candidatas têm a classe fixada (11 PATIO, 4 ORGANIZACAO REVISADO)", () => {
  for (const [rota, prova] of Object.entries(CANDIDATAS_PATIO)) {
    assert.deepEqual(instantaneo[rota], { escopo: "PATIO", prova }, `${rota} é PATIO`);
  }
  for (const rota of LEITURAS_FILIAL) {
    assert.equal(instantaneo[rota]?.escopo, "ORGANIZACAO", `${rota}: escopo`);
    assert.equal(instantaneo[rota]?.motivo, MOTIVO_FILIAL, `${rota}: motivo da decisão do dono`);
  }
  for (const rota of ESCRITAS_FILIAL) {
    assert.deepEqual(instantaneo[rota], { escopo: "PATIO", prova: PATIO_FILIAL }, `${rota}: exige a filial ou a empresa inteira (B-SEG-FILIAL-ESCRITA)`);
    assert.equal(base.includes(rota), false, `${rota} fora da base congelada`);
  }
});

test("SEG-ROTAS C03 · forma por classe, âncora PATIO, NA PLATAFORMA só em caminho de plataforma, 401/403 sem ator", () => {
  const violacoes: string[] = censo.conferirCenso(vivas, instantaneo, base, sondas);
  assert.deepEqual(semSonda(violacoes), [], "forma, prova PATIO, plataforma, catraca");
  const permitidas = new Set(SEM_ATOR_FORA_401_403.map(linhaSemAtor));
  assert.deepEqual(violacoes.filter((v) => !permitidas.has(v) && v.startsWith("sem-ator-fora-401-403 ")), [], "PATIO/ORGANIZACAO sem ator fora de 401/403");
  const rotasOrganizacaoDoTremV = [
    "GET /api/v1/financial-yard-stamps/batches",
  ];
  for (const rota of rotasOrganizacaoDoTremV) {
    assert.equal(instantaneo[rota]?.escopo, "ORGANIZACAO", `${rota}: escopo de organização`);
  }
  assert.deepEqual(instantaneo["GET /api/v1/me/phone"], {
    escopo: "NA",
    motivo: "SESSAO_PROPRIA: telefone do usuário da sessão",
  });
  const rotasPatioDosTrens = [
    // Manutenção pelo pátio de base da viatura (B-VIATURA-PATIO-BASE): tests/b-cad-vehicle-base-yard-db.test.ts.
    "GET /api/v1/maintenance-orders",
    "GET /api/v1/maintenance-orders/:maintenanceOrderId",
    "PATCH /api/v1/maintenance-orders/:maintenanceOrderId",
    "GET /api/v1/maintenance-orders/:maintenanceOrderId/items",
    "POST /api/v1/maintenance-orders/:maintenanceOrderId/items",
    "PATCH /api/v1/maintenance-orders/:maintenanceOrderId/items/:itemId",
    "DELETE /api/v1/maintenance-orders/:maintenanceOrderId/items/:itemId",
    // Abertura, sugestão de odômetro e conta a pagar da manutenção; multas e avarias inteiras: a mesma prova.
    "GET /api/v1/fines",
    "POST /api/v1/fines",
    "GET /api/v1/fines/:fineId",
    "PATCH /api/v1/fines/:fineId",
    "GET /api/v1/damages",
    "POST /api/v1/damages",
    "GET /api/v1/damages/:damageId",
    "PATCH /api/v1/damages/:damageId",
    "GET /api/v1/damages/:damageId/attachments",
    "POST /api/v1/damages/:damageId/attachments",
    "DELETE /api/v1/damages/:damageId/attachments/:attachmentId",
    "GET /api/v1/damages/:damageId/attachments/:attachmentId/download",
    "POST /api/v1/damages/:damageId/discount-decision",
    "GET /api/v1/fines/:id/payable",
    "POST /api/v1/fines/:id/payable",
    "DELETE /api/v1/fines/:id/payable",
    "POST /api/v1/maintenance-orders",
    "GET /api/v1/maintenance-orders/odometer-suggestion",
    "GET /api/v1/maintenance-orders/:id/payable",
    "POST /api/v1/maintenance-orders/:id/payable",
    "DELETE /api/v1/maintenance-orders/:id/payable",
    "PATCH /api/v1/yards/:yardId",
    "PUT /api/v1/parties/legal-entities/branches/:targetId/:partyId",
    // Y: provedor por pátio; leitura e troca só no alcance de quem pede (tests/b-prov-f3-assignments-db.test.ts).
    "GET /api/v1/provider-assignments",
    "POST /api/v1/provider-assignments",
    "POST /api/v1/provider-assignments/end",
    // Pedido de mudança da conta de pagamento: o alcance é relido na transação (tests/b-prov-f3b-change-requests-db.test.ts).
    "GET /api/v1/provider-change-requests",
    "POST /api/v1/provider-change-requests",
    "POST /api/v1/provider-change-requests/:requestId/cancel",
    "POST /api/v1/provider-change-requests/:requestId/confirm",
    // Y: tomada do chamado pelo motorista (B-LEG-M09-04c), no alcance efetivo lido na transação.
    "GET /api/v1/authority-removals/claims",
    "POST /api/v1/authority-removals/:callId/claim",
    // Y: versão exata do documento, confirmação da vistoria antiga, edital mensal em PDF e conferência da diferença do caixa.
    "GET /api/v1/impound-processes/:processId/documents/:documentId/versions/:version",
    "GET /api/v1/impound-processes/:processId/legacy-inspection-confirmation",
    "GET /api/v1/reports/notification-edicts/monthly/pdf",
    "POST /api/v1/yard-cash-sessions/:cashSessionId/review",
    // Y: motivo da recepção pendente, no alcance de pátio do processo.
    "POST /api/v1/impound-processes/:processId/reception-pending",
    "POST /api/v1/impound-processes/:processId/online-payment/requery",
    "POST /api/v1/impound-processes/:processId/online-payment/reissue",
    // Fotos da triagem: o chamado e cada origem da foto respeitam o alcance por pátio.
    "GET /api/v1/authority-removals/:callId/photos",
    "GET /api/v1/authority-removals/:callId/photos/:photoRef",
    // X: prévia e leitura dos lotes de baixa e lista de vagas para estorno.
    "GET /api/v1/financial-title-settlement-batches",
    "GET /api/v1/financial-title-settlement-batches/:settlementBatchId",
    "POST /api/v1/financial-title-settlement-batches/preview",
    "GET /api/v1/impound-processes/:processId/settlement-receipt/:id/reverse/spots",
    // W: edição de dados pessoais exige alcance e gestão efetiva do alvo.
    "PATCH /api/v1/users/:userId/personal-data",
    // V: o acervo recorta as fontes de vistoria e financeiro por organização, filial e pátio.
    "GET /api/v1/legacy-archive/export",
    "GET /api/v1/legacy-archive/records",
    "GET /api/v1/legacy-archive/records/:recordId",
    "GET /api/v1/legacy-archive/records/:recordId/attachments",
    "GET /api/v1/legacy-archive/records/:recordId/attachments/:attachmentId/file",
    "GET /api/v1/legacy-archive/summary",
    "POST /api/v1/approvals/legacy-archive-exports",
    // U: alcance do processo, dos usuários e da base das viaturas da OS.
    "GET /api/v1/impound-processes/:processId/reception-documents",
    "POST /api/v1/impound-processes/:processId/reception-documents/confirm",
    "GET /api/v1/users/personal-data-status",
    "GET /api/v1/work-orders/vehicle-options",
    // T: sugestão de entrada no recorte do processo e da vistoria (b-fecha-recepcao-sugestao-db).
    "GET /api/v1/impound-processes/:processId/inspection/suggestion",
    // Relação de retirados e pátios de destino da troca (R): alcance da pessoa, provados em tests/b-leg-m06-06-pickup-report-db.test.ts
    // e nos testes da troca de pátio.
    "GET /api/v1/auction-pickups",
    "GET /api/v1/impound-processes/:processId/yard-transfer-options",
    // Pagamento pela internet retido (S): lista e lançamento só dos processos no alcance da pessoa (n9-onlbaixa).
    "GET /api/v1/impound-payments/held",
    "POST /api/v1/impound-processes/:id/online-payments/:intentId/apply-held",
    // Fotos e documentos da vistoria antiga (S), provadas nos testes b-leg-m02-15c.
    "GET /api/v1/legacy-archive/processes/:processId/media",
    "GET /api/v1/legacy-archive/processes/:processId/media/:attachmentId/file",
    // Entrada avulsa do caixa (Q): registro e estorno no pátio da pessoa, provados em tests/b-caixa-entrada-avulsa-db.test.ts.
    "POST /api/v1/yard-cash-sessions/:cashSessionId/cash-ins",
    "POST /api/v1/yard-cash-sessions/cash-ins/:cashInId/reverse",
    // Vistorias do sistema antigo no processo (R), provada nos testes b-leg-m02-15c.
    "GET /api/v1/legacy-archive/processes/:processId/inspections",
    // Correção do Financeiro em saída de gaveta fechada (R), provada em tests/b-caixa-saidas-db.test.ts.
    "POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/finance-reverse",
    "GET /api/v1/impound-processes/:processId/manual-fiscal-documents",
    "POST /api/v1/impound-processes/:processId/manual-fiscal-documents",
    "POST /api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/void",
    // Ficha da nota por processo (X), com organização e pátio persistidos em tests/b-leg-m07-02c0-nfse-read-db.test.ts.
    "GET /api/v1/impound-processes/:processId/nfse",
    "GET /api/v1/service-quotes/options/work-order-yard",
    "POST /api/v1/service-quotes/:serviceQuoteId/reject",
    // NOTAMAO3 (H): anexos da nota no mesmo recorte de processo e pátio.
    "GET /api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files",
    "GET /api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files/:attachmentId",
    "POST /api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files",
    // F19, LV e FROTAELINK (K): vínculo municipal, confirmação da vistoria e gestão de links têm alcance revalidado.
    "GET /api/v1/fiscal/yards/:yardId/charge-service-links",
    "PUT /api/v1/fiscal/yards/:yardId/charge-service-links",
    "POST /api/v1/fiscal/service-classifications/:classificationId/activate",
    "PUT /api/v1/fiscal/service-classifications/:classificationId/municipal-evidence",
    "POST /api/v1/impound-processes/:processId/legacy-inspection-confirmation",
    "POST /api/v1/purchase-quotes/:quoteId/share",
    "POST /api/v1/purchase-quotes/:quoteId/share/revoke",
    "POST /api/v1/financial-titles/:financialTitleId/classification",
    "POST /api/v1/maintenance-orders/:maintenanceOrderId/workshop",
    "POST /api/v1/impound-processes/:processId/documents/:documentType/issue-and-print", // TS-1, F06
    "GET /api/v1/impound-processes/:processId/charges/:chargeId/nfse/eligibility", // FISCUNIAO
    "GET /api/v1/reports/release-queue/export",
    "GET /api/v1/reports/release-queue/exports/:exportJobId",
    "GET /api/v1/auction-pickups/export", // B-LEG-M06-06: geração pelo alcance do solicitante
    "GET /api/v1/auction-pickups/exports/:exportJobId", // B-LEG-M06-06: download pelo mesmo alcance
    "GET /api/v1/fiscal/documents/daily-summary", // B-LEG-M07-07: resumo fiscal por pátio
    "GET /api/v1/fiscal/documents/:id/print",
    "GET /api/v1/fiscal/documents/report",
    "POST /api/v1/auction-events/:eventId/lots/preview", // prévia do saldo dos aptos, só leitura
    "PUT /api/v1/financial-accounts/:financialAccountId/yards", // pátios da conta (B-LEG-M04-06)
    "GET /api/v1/payouts", // B-LEG-M05-10
    "GET /api/v1/payouts/:payoutId", // B-LEG-M05-10
    "GET /api/v1/payouts/summary", // B-LEG-M05-10
    // B-LEG-M05-03 (F3): conferência do pagamento (tests/leg-m05-03-reconcile-db.test.ts).
    "GET /api/v1/payouts/reconciliation/:intentId",
    // B-LEG-M05-04a: repasse do sistema antigo (tests/b-leg-m05-04-payout-history-db.test.ts, T-16).
    "GET /api/v1/legacy-archive/payouts",
    "GET /api/v1/legacy-archive/payouts/:groupId",
    // Trem AB: perfil fiscal confere o pátio do caminho e o lote confere o alcance de cada processo.
    "GET /api/v1/payouts/yards/:yardId/tax-profile",
    "POST /api/v1/payouts/yards/:yardId/tax-profile",
    "POST /api/v1/impound-processes/legacy-billed-periods/batch",
    // Leituras da Frota, margem e justificativa passam pelo recorte de pátio da fonte.
    "GET /api/v1/fuel-logs/fleet-consumption",
    // Retorno do leilão e lote enviado por fora, no alcance do pátio do lote: tests/auction-return.test.ts.
    "GET /api/v1/auction-events/:eventId/lots/:lotId/sent-outside",
    "POST /api/v1/auction-events/:eventId/lots/:lotId/sent-outside",
    // Correção do resultado decidida por outra pessoa: tests/leilao-correcao-resultado-rota.test.ts.
    "GET /api/v1/auction-events/:eventId/result-imports",
    "GET /api/v1/auction-events/:eventId/result-differences",
    "POST /api/v1/auction-events/:eventId/result-differences",
    "POST /api/v1/auction-events/:eventId/result-differences/decide",
    "GET /api/v1/auction-events/:eventId/return",
    "POST /api/v1/auction-events/:eventId/return/entries",
    "POST /api/v1/auction-events/:eventId/return/entries/:entryId/confirm",
    "POST /api/v1/auction-events/:eventId/return/entries/:entryId/send-back",
    // Abastecimentos e faturas do cartão da frota por pátio: tests/b-frota-interligada-f3-db.test.ts.
    "GET /api/v1/fuel-logs",
    "GET /api/v1/fuel-logs/summary",
    "GET /api/v1/fuel-logs/:fuelLogId",
    "PATCH /api/v1/fuel-logs/:fuelLogId",
    "GET /api/v1/fleet-cards/invoices",
    "GET /api/v1/fleet-cards/invoices/titles",
    "GET /api/v1/me/vehicle-margins",
    "GET /api/v1/work-orders/:workOrderId/fleet-cost",
    "POST /api/v1/mobile/checklist-runs/:runId/collection-justification",
    "GET /api/v1/payouts/yards/:yardId/rules/history", // B-LEG-M05-10
    "GET /api/v1/reports/monthly-authority-information", // B-LEG-M13-05: prestação mensal
    "GET /api/v1/reports/monthly-authority-information/export",
    "GET /api/v1/reports/monthly-authority-information/exports/:exportJobId",
    "GET /api/v1/impound-processes/spot-options", // B-FECHA-RECEPCAO: alcance do pátio para alocação
    "POST /api/v1/expense-reports/:reportId/manager-approval", // alcance do gestor sobre o solicitante
    // Avaliação do Financeiro: pátio da OS do relatório (ou alcance do gestor, ao devolver).
    "POST /api/v1/expense-reports/:reportId/finance-approval",
    "POST /api/v1/expense-reports/:reportId/rejection",
    "POST /api/v1/expense-reports/:reportId/return",
    "GET /api/v1/checklist-runs/overview", // painel de vistorias: tests/checklist-overview-db.test.ts
    "GET /api/v1/checklist-runs/:runId/overview",
    "GET /api/v1/checklist-runs/:runId/print",
    // Repasses do trem AD: a sessão e o registro do repasse determinam o pátio.
    "POST /api/v1/payouts/charges/:chargeId/refunds",
    "POST /api/v1/payouts/duplicate-refund-cases/:caseId/confirm",
    "POST /api/v1/payouts/holds/:holdId/releases",
    "POST /api/v1/payouts/reconciliation/:intentId",
    // B-LEG-M13-05c: recebimentos por destinatário, no alcance de pátio de quem pede.
    "GET /api/v1/reports/payment-receipts",
    "GET /api/v1/reports/payment-receipts/export",
    "GET /api/v1/reports/payment-receipts/exports/:exportJobId",
    // Vistoria de saída pela web: o alcance efetivo de quem pede confere o pátio do processo.
    "POST /api/v1/impound-processes/:processId/yard-exit-checklist",
    // CT-e do processo: a transação confere o pátio do processo antes de ler, confirmar o trajeto ou emitir.
    "GET /api/v1/impound-processes/:processId/cte",
    "POST /api/v1/impound-processes/:processId/cte",
    "GET /api/v1/impound-processes/:processId/cte/transport-confirmation",
    "PUT /api/v1/impound-processes/:processId/cte/transport-confirmation",
    // Pós-venda do leilão no pátio de quem pede: tests/ag-leilao-pos-venda-patio-db.test.ts.
    "GET /api/v1/impound-processes/:processId/auction/accounting",
    "POST /api/v1/impound-processes/:processId/auction/accounting",
    "POST /api/v1/impound-processes/:processId/auction/winner",
    "POST /api/v1/auction-receipt-imports",
    "GET /api/v1/auction-receipt-imports",
    "GET /api/v1/auction-receipt-imports/:importId",
    "POST /api/v1/auction-events/:eventId/payments/confirm",
    "GET /api/v1/auction-events/:eventId/lot-notices",
    "POST /api/v1/auction-events/:eventId/lot-notices/:noticeId/retry",
  ];
  for (const rota of rotasPatioDosTrens) assert.equal(instantaneo[rota]?.escopo, "PATIO", `${rota}: escopo de pátio`);
  const patio = Object.values(instantaneo).filter((valor) => valor.escopo === "PATIO");
  const patioAnterior = Object.entries(instantaneo).filter(([rota, valor]) =>
    valor.escopo === "PATIO" && !rotasPatioDosTrens.includes(rota),
  );
  // + 2 da abertura do processo (B-FECHA-RECEPCAO-TELA F0): GET /impound-processes/entry-options e GET
  // /impound-processes/entry-charge-suggestion. O recorte é provado em tests/b-fecha-recepcao-acesso-db.test.ts (T-REC-11b e 11c).
  // + 2 das fotos do sistema antigo no processo (B-LEILAO-ENVIO-E-RETORNO FA1), provadas em tests/leg-fotos-antigo-processo-db.test.ts.
// + 1 dos pátios em que a pessoa pode abrir OS (B-REQUISITOS-OS-PATIO), provada em tests/b-requisitos-os-patio-opcoes-db.test.ts.
// + 1 do seletor enxuto de pessoas (B-USUARIOS-POR-PATIO F2), provado em tests/b-usuarios-criar-com-patio-db.test.ts.
  // + 2 da troca administrada de e-mail (B-USUARIO-TROCA-EMAIL): POST e DELETE /users/:userId/email-change — o
  // gestor de um só pátio usa dentro do alcance (404 fora dele); provadas em tests/b-usuarios-por-patio-db.test.ts.
  // + 1 das opções do vínculo da OS (B-LEG-M10-03 03a-B): GET /impound-processes/:processId/service-order-link/options
  // — o mesmo recorte de pátio do PUT (canAccessRequiredYard), provado em tests/b-leg-m10-03-service-order-link-db.test.ts.
  // + 1 do desenho da assinatura na ciência da vistoria (app, decisão do dono de 30/12): segue o pátio e o técnico da OS,
  // provado em tests/o6r07c-subresource-scope.test.ts (S-ORDEM).
  // + 1 da escolha de viatura da Frota: a mesma listagem com recorte de GET /work-orders/vehicle-options.
  assert.equal(patioAnterior.length, 136, "136 rotas PATIO (1 da escolha de viatura da Frota + 1 do resultado do mês, B-LEG-M13-07 + 2 das filiais em que a pessoa pode gravar evento e leiloeiro + 1 do desenho da assinatura na ciência da vistoria + 1 do diagnóstico de acesso por tela + 12 de anexos, selos e signatários, B-SEG-ANEXO-GENERICO + 1 do resumo de notas do pátio, B-LEG-M07-02 02c + 1 das opções do vínculo da OS, B-LEG-M10-03 + 4 do detalhe, histórico, correção e notificação da apresentação, B-LEG-M05-08d + 1 da criação de política de comissão, F18 + 6 do repasse do pátio, B-LEG-M05-01 + 5 das saídas do caixa, B-CAIXA-SAIDAS + 1 do vínculo da OS com o processo, B-LEG-M10-03 + 2 da projeção de caixa e do detalhe, B-LEG-M04-06 + 3 da troca de pátio, B-SAIDA-SEM-AUTORIZACAO + 2 do movimento e do histórico do caixa, B-PAGINA-DO-CAIXA F1 + 1 do completar e trocar o pátio da OS, demanda 26 F3 + 6 da triagem de pedidos da autoridade + 12 + 2 do transporte da liberação, B-LEG-M01-06a + 3 da retirada do arrematante, B-LEG-M06-05a + 1 da lista de recibos, B-LEG-M03-04 04d + 3 da conferência do sistema antigo, B-LEG-M03-CONFERENCIA-PERIODO F2 + 2 da abertura do processo, B-FECHA-RECEPCAO-TELA F0 + 1 do estorno da quitação, B-LEG-M03-08a + 2 das fotos do sistema antigo, B-LEILAO-ENVIO-E-RETORNO FA1 + 1 da prévia da quitação, B-FECHA-BALCAO-QUITACAO-TELA A + 4 da escrita da filial, B-SEG-FILIAL-ESCRITA + 2 da Visão da organização, B-USERS-CONCESSAO-PAINEL + 4 do lote e do caixa, B-J4 + 4 do caixa do balcão, B-FECHA-BALCAO-CAIXA C1a + 1 de desfazer a autorização da saída, B-AUTORIZACAO-INTERNA-DESFAZER + 1 dos pátios da nova OS, B-REQUISITOS-OS-PATIO + 20 de títulos e cheques, B-SEG-FINANCEIRO-PATIO + 3 das regras de vistoria por pátio, F21 + 1 dos contadores de mídia do sistema antigo, B-LEG-M02-15b + 3 do relatório de faturamento, B-LEG-M13-04 + 1 da entrega da remoção, B-LEG-M09-04 + 1 do edital mensal, B-LEG-M05-07 + 2 da troca administrada de e-mail, B-USUARIO-TROCA-EMAIL + 1 do seletor de pátios do lançamento + 1 do recebimento de compras + 1 da frota do pátio no app, D-DONO-0101 + 7 dos carros no mapa: posição, vínculo com o técnico e trajeto, B-MAPA-SEM-FROTA)");
  for (const rota of [
    "GET /api/v1/authority-removals",
    "GET /api/v1/authority-removals/:callId",
    "GET /api/v1/authority-removals/:callId/handoff",
    "GET /api/v1/authority-removals/:callId/options",
    "GET /api/v1/authority-removals/claims",
    "PATCH /api/v1/authority-removals/:callId/triage",
    "POST /api/v1/authority-removals/:callId/claim",
    "POST /api/v1/authority-removals/:callId/merge",
    "POST /api/v1/authority-removals/:callId/receive",
  ]) assert.equal(instantaneo[rota]?.escopo, "PATIO", `${rota}: escopo de pátio`);
  for (const valor of patio) assert.ok(censo.provaConfere(valor.prova), `prova ${valor.prova} existe no código`);
});

test("SEG-ROTAS C04 · catraca: LEGADO só na base congelada e base com TETO_LEGADO entradas", () => {
  assert.equal(base.length, TETO_LEGADO, "a base tem TETO_LEGADO entradas (a catraca só desce)");
  const legados = Object.keys(instantaneo).filter((rota) => instantaneo[rota]!.escopo === "ORGANIZACAO" && instantaneo[rota]!.motivo === "LEGADO").sort();
  assert.deepEqual(legados, base, "LEGADO no instantâneo = base congelada");
  assert.deepEqual(
    censo.conferirCenso(vivas, instantaneo, base).filter((v: string) => /^(legado-fora-da-base|base-sem-legado|base-fora-de-ordem)/.test(v)),
    [],
  );
});

test("SEG-ROTAS C05 · mutação: rota injetada zz-seg-sem-escopo sem declaração acende o censo", async () => {
  const [{ createApp }, { injetarRota }] = await Promise.all([import("../src/app.js"), import("./fixtures/san3-18-formas/inject.mts")]);
  const outro = createApp();
  injetarRota(outro, "get", "/zz-seg-sem-escopo");
  const injetadas = censo.chavesVivas(walk.percorrerApp(outro));
  assert.ok(injetadas.includes("GET /api/v1/zz-seg-sem-escopo"), "o walk enxerga a rota injetada");
  assert.deepEqual(censo.conferirCenso(injetadas, instantaneo, base), ["sem-declaracao GET /api/v1/zz-seg-sem-escopo"]);
});

test("SEG-ROTAS C06 · o walk e o instantâneo san3-18 enumeram as mesmas rotas", () => {
  const san318 = Object.keys(JSON.parse(fs.readFileSync(new URL("./fixtures/san3-18-route-modules.json", import.meta.url), "utf8"))).sort();
  assert.deepEqual(vivas, san318);
});

test("SEG-ROTAS C07 · rotas sem ator fora de 401/403: só as da lista fechada, com status e reason medidos e sem dado no corpo", async () => {
  const medidas = Object.entries(sondas)
    .filter(([rota, r]) => r.status !== 401 && r.status !== 403 && ["PATIO", "ORGANIZACAO"].includes(instantaneo[rota]?.escopo ?? ""))
    .map(([rota, r]) => linhaSemAtor([rota, r.status, String(r.reason)]))
    .sort();
  assert.deepEqual(medidas, SEM_ATOR_FORA_401_403.map(linhaSemAtor).sort(), "lista fechada nos dois sentidos");
  for (const [rota, status, reason] of [...SEM_ATOR_FORA_401_403, ...ANEXOS_SEM_ATOR]) {
    const espaco = rota.indexOf(" ");
    const metodo = rota.slice(0, espaco);
    const url = amb.base + walk.preencherParametros(rota.slice(espaco + 1), () => "0b9f6a2e-1c3d-4e5f-8a7b-9c0d1e2f3a4b");
    const resposta = await fetch(url, { method: metodo, headers: { "content-type": "application/json" }, body: metodo === "GET" ? undefined : "{}" });
    assert.equal(resposta.status, status, `${rota}: status sem ator`);
    const corpo = (await resposta.json()) as { error?: { reason?: string }; data?: unknown };
    assert.deepEqual(Object.keys(corpo), ["error"], `${rota}: corpo contém somente o erro`);
    assert.equal(corpo.error?.reason, reason, `${rota}: motivo sem ator`);
  }
});
