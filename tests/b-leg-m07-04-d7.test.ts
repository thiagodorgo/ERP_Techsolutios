import { recipientForStart } from "./helpers/release-recipient-start.js";
// B-LEG-M07-04 (04c-D7) — provas em MEMÓRIA da guarda falha-fechada do rito fiscal (plano B-LEG-M07-04 §4).
// Documento fiscal VIVO (DRAFT/PROCESSING/UNKNOWN/CONFIRMED/CANCELLING) exige rito concluído antes de estornar,
// reabrir (release/revert) ou ajustar manualmente o ledger (ADJUSTMENT não-zero) / corrigir a data de entrada.
// Um só predicado (fiscal-reversal.guard.ts): a memória delega por import dinâmico (ciclo P04C-16).
//
//  - T04C-06  dupla porta 403/422 na rota de revogação (RBAC antes, rito dentro da tx).
//  - T04C-09  predicado de memória em AMBOS os escritores (release/revert + settle com estorno).
//  - T04C-10  contrato: o 422 público NÃO revela id/status/pátio/tenant do documento.
//  - T04C-11  correção da data de entrada com documento vivo → 422 SEM escrita.
//  - T04C-19  ADJUSTMENT manual negativo/positivo (zero e não-ADJUSTMENT passam; terminal passa).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { createChargeServiceWithResolver, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import {
  getMemoryFiscalDocumentRepositoryForTests,
  memoryCteCancelRepository,
  resetFiscalDocumentRuntimeForTests,
} from "../src/modules/fiscal/fiscal-document.service.js";
import type { CteDocument } from "../src/modules/fiscal/cte-cancel.repository.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { getMemoryFinancialAccountRepositoryForTests, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";
import { resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { resetServiceCatalogRuntimeForTests } from "../src/modules/service-catalog/service-catalog.service.js";
import type { TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

const SP = "America/Sao_Paulo";

function makeTariff(unitPrice: number): Tariff {
  const now = new Date();
  return { id: randomUUID(), tenantId: "tenant", priceTableId: randomUUID(), name: "Diária", unitPrice, currency: "BRL", origin: "test", status: "active", isActive: true, createdAt: now, updatedAt: now };
}

const fixedResolver = (unitPrice: number): TariffResolver => async () => makeTariff(unitPrice);

function chargeActor(tenantId: string): ChargeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
}

function releaseActor(tenantId: string, userId = randomUUID()): ReleaseActorContext {
  return { tenantId, userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "release:revert"] };
}

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  resetServiceCatalogRuntimeForTests();
}

function document(tenantId: string, processId: string, overrides: Partial<FiscalDocument> = {}): FiscalDocument {
  const now = new Date("2026-12-01T12:00:00.000Z");
  return {
    id: randomUUID(), tenantId, processId, chargeId: randomUUID(), yardId: randomUUID(),
    documentType: "NFSE", status: "CONFIRMED", totalAmount: "100.00", currency: "BRL",
    recipientRole: "OWNER", recipientSnapshot: {
      role: "OWNER", partyId: randomUUID(), displayName: "Pessoa sintética", documentType: "CPF",
      documentKey: "39053344705", street: "Rua sintética", number: "1", neighborhood: "Centro",
      city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
    },
    classificationId: randomUUID(), taxRuleId: randomUUID(), issuerSettingId: randomUUID(),
    serviceSnapshot: { serviceCode: "06.04", description: "Serviço", amountCents: "10000", issCents: "500",
      ratePercent: "5", regime: "1", taxCode: "ISS", provisionMunicipalityCode: "3550308",
      issuerMunicipalityCode: "3550308", businessDate: "2026-12-01", competence: "2026-12" },
    actorId: randomUUID(), clientActionId: randomUUID(), payloadDigest: "synthetic", dispatchState: "DONE",
    externalId: null, issuedAt: now, createdAt: now, updatedAt: now,
    ...overrides,
  };
}

function seedFiscal(tenantId: string, processId: string, status: FiscalDocument["status"]): FiscalDocument {
  const doc = document(tenantId, processId, { status });
  getMemoryFiscalDocumentRepositoryForTests().seedDocumentForTests(doc);
  return doc;
}

// Processo ACTIVE_CUSTODY no molde da suíte de revogação (b-leg-m09-05-release-reversal.test.ts).
async function makeActiveProcess(tenantId: string): Promise<{ processId: string; profileId: string }> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const now = new Date();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId,
    originAuthority: "Autoridade solicitante", unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: now, actorId: undefined,
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: now, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: now, actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS",
  });
  return { processId: process.id, profileId };
}

// Libera + aprova (espelho do ato de autoridade) e liga uma decisão APPROVED, para a revogação ter alvo válido.
async function approveRelease(tenantId: string, processId: string, approverId = randomUUID()): Promise<void> {
  const release = createMemoryReleaseService();
  const started = await release.start(releaseActor(tenantId, approverId), processId, { ...recipientForStart, recipient_name: "Fulano de Tal" });
  await release.approve(releaseActor(tenantId, approverId), processId, { authority_reference: "OF-APROV", ...(await attachReleaseDocument(releaseActor(tenantId, approverId), processId)) });
  getMemoryReleaseRepositoryForTests().seedAuthorityDecisionForTests(tenantId, started.release.id, randomUUID());
}

// Processo com entrada no passado e diárias já acumuladas (5 diárias de R$ 40,00 até asOf), para exercitar o
// estorno do settle (sobre-acúmulo). Congelar retroativamente com `seedProcessForTests({ frozenAt: enteredAt })`
// transforma TODAS as diárias em sobre-acumuladas (nAccrueAtFreeze = 0), o gatilho do estorno LÍQUIDO do ato.
async function openAccruedProcess(tenantId: string): Promise<{ processId: string; profileId: string; enteredAt: Date }> {
  const impound = getMemoryImpoundRepositoryForTests();
  const charge = getMemoryChargeRepositoryForTests();
  const profileId = randomUUID();
  const enteredAt = new Date("2026-01-01T03:00:00.000Z"); // 01/01 00:00 em SP
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId,
    originAuthority: "Autoridade de teste", unidentifiedReason: "Aguardando vistoria", completedAt: enteredAt, actorId: undefined,
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined },
  });
  charge.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: "svc-daily",
  });
  charge.setTimezoneForTests(tenantId, process.id, SP);
  const asOf = new Date("2026-01-06T03:00:00.000Z"); // 06/01 00:00 em SP
  const service = createChargeServiceWithResolver(fixedResolver(40));
  await service.accrueProcess(tenantId, process.id, asOf, undefined);
  const dailies = (await charge.listCharges({ tenantId, processId: process.id })).filter((line) => line.kind === "DAILY");
  assert.equal(dailies.length, 5, "pré-condição: cinco diárias acumuladas");
  return { processId: process.id, profileId, enteredAt };
}

// Congela o processo retroativamente em `frozenAt` (retrato over-accrual do teste DB R-0/T-05).
async function freezeProcess(tenantId: string, processId: string, frozenAt: Date): Promise<void> {
  const impound = getMemoryImpoundRepositoryForTests();
  const current = await impound.findProcessById(tenantId, processId);
  assert.ok(current, "pré-condição: processo existe para congelar");
  impound.seedProcessForTests({ ...current, frozenAt });
}

type RevertPort = { status: number; text: string };

async function withReleaseRouter(
  service: ReturnType<typeof createMemoryReleaseService>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const { tenantContextMiddleware } = await import("../src/modules/core-saas/middleware/tenant-context.middleware.js");
  const { createReleaseRouter } = await import("../src/modules/release/release.routes.js");
  const app = express();
  app.use(express.json());
  app.use(tenantContextMiddleware);
  app.use("/api/v1", createReleaseRouter(async () => service));
  const server: Server = app.listen(0);
  try {
    const baseUrl = await new Promise<string>((resolve) => server.once("listening", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function postRevert(baseUrl: string, tenantId: string, userId: string, processId: string, permissions: string): Promise<RevertPort> {
  const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/release/revert`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "legacy_unit_manager", "x-permissions": permissions },
    body: JSON.stringify({ reason: "Reanálise", reference: "OF-APROV", client_action_id: randomUUID() }),
  });
  return { status: response.status, text: await response.text() };
}

function isFiscalRitoError(error: unknown): boolean {
  const e = error as { statusCode?: number; reason?: string; code?: string };
  return e.statusCode === 422 && e.reason === "fiscal_rito_required";
}

// ──────────────────────────────────────────────────────────────────────────────────────────────────────
// T04C-09 — predicado de memória em AMBOS os escritores: release/revert (reabertura) e settle com estorno.
// ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("T04C-09 D7 em memória: release/revert e settle com estorno recusam documento vivo e passam terminal", async () => {
  // (A) release/revert — documento CONFIRMED barra a revogação; REJECTED deixa passar.
  {
    resetAll();
    const tenantId = randomUUID();
    const { processId } = await makeActiveProcess(tenantId);
    await approveRelease(tenantId, processId);
    const release = createMemoryReleaseService();

    const live = seedFiscal(tenantId, processId, "CONFIRMED");
    const revokerId = randomUUID();
    await assert.rejects(
      release.revert(releaseActor(tenantId, revokerId), processId, { reason: "Reanálise", reference: "OF-APROV", client_action_id: randomUUID() }),
      isFiscalRitoError,
      "revogação com documento vivo deve recusar 422",
    );
    assert.equal(getMemoryReleaseRepositoryForTests().readReversalsForTests().length, 0, "nenhuma revogação gravada");

    // Documento terminal no MESMO processo: a revogação passa e grava UMA reversão.
    getMemoryFiscalDocumentRepositoryForTests().reset();
    seedFiscal(tenantId, processId, "REJECTED");
    const view = await release.revert(releaseActor(tenantId, revokerId), processId, { reason: "Reanálise", reference: "OF-APROV", client_action_id: randomUUID() });
    assert.equal(view.release.status, "REVOKED");
    assert.equal(getMemoryReleaseRepositoryForTests().readReversalsForTests().length, 1, "terminal deixa gravar");
    void live;
  }

  // (B) settle com estorno — documento CONFIRMED barra o ato de reconciliação (estornos líquidos > 0);
  // REJECTED deixa a reconciliação estornar as sobre-acumuladas.
  {
    resetAll();
    const tenantId = randomUUID();
    const { processId, enteredAt } = await openAccruedProcess(tenantId);
    await freezeProcess(tenantId, processId, enteredAt);
    const service = createChargeServiceWithResolver(fixedResolver(40));

    seedFiscal(tenantId, processId, "CONFIRMED");
    await assert.rejects(
      service.settle(chargeActor(tenantId), processId, { amount: "0.00", client_action_id: randomUUID() }),
      isFiscalRitoError,
      "reconciliação com documento vivo deve recusar 422",
    );
    const afterBlock = await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId });
    assert.equal(afterBlock.filter((line) => line.kind === "ADJUSTMENT").length, 0, "nenhum ADJUSTMENT de estorno gravado");

    getMemoryFiscalDocumentRepositoryForTests().reset();
    seedFiscal(tenantId, processId, "REJECTED");
    const result = await service.settle(chargeActor(tenantId), processId, { amount: "0.00", client_action_id: randomUUID() });
    assert.equal(result.kind, "reconciliation", "devido zero ⇒ reconciliação");
    assert.equal(result.kind === "reconciliation" && result.estornoCount, 5, "terminal deixa estornar as 5 sobre-acumuladas");
  }
});

test("T04B-11 D7 recusa estorno e reabertura com CT-e vivo e libera após cancelamento", async () => {
  function seedConfirmedCte(tenant_id: string, process_id: string) {
    const cte: CteDocument = {
      id: randomUUID(), tenant_id, process_id, yard_id: randomUUID(), status: "CONFIRMED",
      number: 7, issuer_document: "00000000000000", environment: "HOMOLOGATION", access_key: "0".repeat(44), cancelled_at: null,
    };
    memoryCteCancelRepository.seed(cte);
    return () => memoryCteCancelRepository.seed({ ...cte, status: "CANCELLED", cancelled_at: new Date() });
  }

  resetAll();
  const releaseTenant = randomUUID();
  const { processId: releaseId } = await makeActiveProcess(releaseTenant);
  await approveRelease(releaseTenant, releaseId);
  const cancelReleaseCte = seedConfirmedCte(releaseTenant, releaseId);
  const release = createMemoryReleaseService();
  const actor = releaseActor(releaseTenant);
  const revert = () => release.revert(actor, releaseId, {
    reason: "Reanálise", reference: "OF-APROV", client_action_id: randomUUID(),
  });
  await assert.rejects(revert(), isFiscalRitoError);
  assert.equal(getMemoryReleaseRepositoryForTests().readReversalsForTests().length, 0);
  cancelReleaseCte();
  assert.equal((await revert()).release.status, "REVOKED");
  assert.equal(getMemoryReleaseRepositoryForTests().readReversalsForTests().length, 1);

  const chargeTenant = randomUUID();
  const { processId, enteredAt } = await openAccruedProcess(chargeTenant);
  await freezeProcess(chargeTenant, processId, enteredAt);
  const cancelChargesCte = seedConfirmedCte(chargeTenant, processId);
  const service = createChargeServiceWithResolver(fixedResolver(40));
  const settle = () => service.settle(chargeActor(chargeTenant), processId, { amount: "0.00", client_action_id: randomUUID() });
  const ledger = () => getMemoryChargeRepositoryForTests().listCharges({ tenantId: chargeTenant, processId });
  const before = await ledger();
  await assert.rejects(settle(), isFiscalRitoError);
  assert.deepEqual(await ledger(), before);
  cancelChargesCte();
  const result = await settle();
  assert.equal(result.kind, "reconciliation");
  assert.equal(result.kind === "reconciliation" && result.estornoCount, 5);
  resetAll();
});

// ──────────────────────────────────────────────────────────────────────────────────────────────────────
// T04C-19 — ADJUSTMENT manual: NÃO-zero (ambos os sinais) com documento vivo recusa; zero, REMOVAL/ADDITIONAL
// e documento terminal passam.
// ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("T04C-19 D7 em memória: ADJUSTMENT manual não-zero recusa documento vivo; zero, não-ADJUSTMENT e terminal passam", async () => {
  resetAll();
  const tenantId = randomUUID();
  const { processId } = await makeActiveProcess(tenantId);
  const repo = getMemoryChargeRepositoryForTests();
  const base = {
    tenantId, processId, kind: "ADJUSTMENT" as const,
    quantity: "1.00", unitAmount: "10.00", totalAmount: "-10.00", currency: "BRL",
    description: "Ajuste sintético", actorId: randomUUID(), occurredAt: new Date(),
  };

  seedFiscal(tenantId, processId, "CONFIRMED");
  await assert.rejects(
    repo.createManualCharge(base),
    isFiscalRitoError,
    "ADJUSTMENT negativo com documento vivo recusa",
  );
  await assert.rejects(
    repo.createManualCharge({ ...base, totalAmount: "5.00", unitAmount: "5.00" }),
    isFiscalRitoError,
    "ADJUSTMENT positivo com documento vivo recusa (Emenda 5: ambos os sinais)",
  );
  assert.equal((await repo.listCharges({ tenantId, processId })).length, 0, "nada foi gravado");

  // Zero e não-ADJUSTMENT ficam FORA da guarda.
  await repo.createManualCharge({ ...base, totalAmount: "0.00", unitAmount: "0.00" });
  await repo.createManualCharge({ ...base, kind: "ADDITIONAL", totalAmount: "12.00" });
  assert.equal((await repo.listCharges({ tenantId, processId })).length, 2, "zero e ADDITIONAL passam");

  // Documento terminal deixa o ADJUSTMENT não-zero aprovado.
  getMemoryFiscalDocumentRepositoryForTests().reset();
  seedFiscal(tenantId, processId, "REJECTED");
  const created = await repo.createManualCharge(base);
  assert.equal(created.kind, "ADJUSTMENT");
  assert.equal(created.totalAmount, "-10.00", "terminal deixa gravar o ADJUSTMENT negativo");
});

// ──────────────────────────────────────────────────────────────────────────────────────────────────────
// T04C-11 — correção da data de entrada (escritor de correção) com documento vivo → 422 SEM escrita.
// ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("T04C-11 D7 em memória: correção da data de entrada com documento vivo recusa e não grava nada", async () => {
  resetAll();
  const tenantId = randomUUID();
  const { processId } = await openAccruedProcess(tenantId);
  const repo = getMemoryChargeRepositoryForTests();
  const before = await repo.listCharges({ tenantId, processId });
  const initialDailies = before.filter((line) => line.kind === "DAILY");

  seedFiscal(tenantId, processId, "CONFIRMED");

  const impoundService = createMemoryImpoundService();
  const requesterId = randomUUID();
  const approverId = randomUUID();
  const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });

  // Corrigir para data POSTERIOR estorna as diárias sobre-acumuladas → o guard D7 barra (422) e a unidade
  // de memória repõe o estado (entrada original + diárias intactas).
  await assert.rejects(
    impoundService.update(requester, processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" }),
    isFiscalRitoError,
    "correção da entrada com documento vivo recusa 422",
  );

  const after = await repo.listCharges({ tenantId, processId });
  assert.equal(after.filter((line) => line.kind === "DAILY").length, initialDailies.length, "diárias intactas");
  assert.equal(after.filter((line) => line.kind === "ADJUSTMENT").length, 0, "nenhum ADJUSTMENT de estorno gravado");
  const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
  assert.equal(process?.enteredAt?.toISOString(), "2026-01-01T03:00:00.000Z", "entrada NÃO foi corrigida");

  // Documento terminal: a correção passa e reconcilia.
  getMemoryFiscalDocumentRepositoryForTests().reset();
  seedFiscal(tenantId, processId, "REJECTED");
  await impoundService.update(requester, processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" });
  const corrected = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
  assert.equal(corrected?.enteredAt?.toISOString(), "2026-01-04T03:00:00.000Z", "terminal deixa corrigir");
});

// ──────────────────────────────────────────────────────────────────────────────────────────────────────
// T04C-06 — dupla porta na ROTA de revogação: 403 sem permissão, 422 com documento vivo.
// ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("T04C-06 D7 em memória: rota de revogação responde 403 sem permissão e 422 com documento vivo (não 403)", async () => {
  resetAll();
  const tenantId = randomUUID();
  const { processId } = await makeActiveProcess(tenantId);
  await approveRelease(tenantId, processId);
  seedFiscal(tenantId, processId, "CONFIRMED");
  const release = createMemoryReleaseService();

  await withReleaseRouter(release, async (baseUrl) => {
    // Porta ausente → 403 (RBAC) ANTES de qualquer rito.
    const forbidden = await postRevert(baseUrl, tenantId, randomUUID(), processId, "impound:transition");
    assert.equal(forbidden.status, 403, "sem release:revert a rota recusa 403");

    // Porta presente + documento vivo → 422 fiscal_rito_required (a guarda corre na tx, NÃO é 403/404/409).
    const blocked = await postRevert(baseUrl, tenantId, randomUUID(), processId, "release:revert,impound:transition");
    assert.equal(blocked.status, 422);
    assert.match(blocked.text, /fiscal_rito_required/);
  });
  assert.equal(getMemoryReleaseRepositoryForTests().readReversalsForTests().length, 0, "nenhuma revogação gravada pela porta");
});

// ──────────────────────────────────────────────────────────────────────────────────────────────────────
// T04C-10 — contrato: o 422 público NÃO revela id/status/pátio/tenant do documento (corpo estável).
// ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("T04C-10 D7 em memória: o erro 422 público não vaza id/status/pátio/tenant do documento", async () => {
  resetAll();
  const tenantId = randomUUID();
  const { processId } = await makeActiveProcess(tenantId);
  const live = seedFiscal(tenantId, processId, "CONFIRMED");
  const repo = getMemoryChargeRepositoryForTests();

  let errorText = "";
  try {
    await repo.createManualCharge({
      tenantId, processId, kind: "ADJUSTMENT",
      quantity: "1.00", unitAmount: "10.00", totalAmount: "-10.00", currency: "BRL",
      description: "Ajuste sintético", actorId: randomUUID(), occurredAt: new Date(),
    });
  } catch (error) {
    const e = error as { statusCode?: number; code?: string; reason?: string; message?: string };
    assert.equal(e.statusCode, 422);
    assert.equal(e.code, "FISCAL_RITO_REQUIRED");
    assert.equal(e.reason, "fiscal_rito_required");
    assert.equal(e.message, "A live fiscal document requires the fiscal rite to be concluded before this operation.");
    errorText = JSON.stringify({ statusCode: e.statusCode, code: e.code, reason: e.reason, message: e.message });
  }
  assert.notEqual(errorText, "", "o erro foi lançado");

  // Nada do documento/processo/tenant aparece no corpo público.
  for (const secret of [live.id, live.chargeId, live.yardId, tenantId, processId, "CONFIRMED", "NFSE"]) {
    assert.ok(!errorText.includes(secret), `o corpo público não pode conter ${secret}`);
  }
});
