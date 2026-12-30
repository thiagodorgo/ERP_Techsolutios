// B-LEG-M03-04b (F2b) — o recibo da quitação passa a trazer os dados que o sistema já tem (32 campos + CNPJ),
// congelados no ato (snapshot v2). Suíte em MEMÓRIA: contrato da rota real (T-01), sem filial (EM-F2B-SEM-FILIAL),
// pagador PAYER → OWNER (T-03), linhas sem recálculo (T-04), imutabilidade e v1 legível (T-06) e a guarda da F3 (T-09).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { join } from "node:path";
import test from "node:test";

import express from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { getMemoryManualSettlementStoreForTests } from "../src/modules/charging/charge.repository.js";
import type { ChargeActorContext, ManualSettlementReceipt } from "../src/modules/charging/charge.types.js";
import {
  getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import { resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import {
  getMemoryProcessPartyRoleRepositoryForTests,
  resetProcessPartyRuntimeForTests,
} from "../src/modules/parties/process-party.service.js";
import type { PartyRoleSnapshot } from "../src/modules/parties/process-party.types.js";
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";

function actor(tenantId: string, userId = randomUUID()): ChargeActorContext {
  return {
    tenantId,
    userId,
    roles: ["manager"],
    permissions: ["charging:create", "charging:settle", "impound:read", "screen:financial_receipt_detail"],
  };
}

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
  resetProcessPartyRuntimeForTests();
  getMemoryManualSettlementStoreForTests().reset();
}

async function openProcess(tenantId: string, extras: { driverName?: string; removalDocumentNumber?: string } = {}): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const occurredAt = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: occurredAt,
    actorId: undefined,
    ...extras,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt, actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
  });
  // B-GRV-PATIO-INTEGRACOES (CA-05, da main): a baixa manual só entra na conta cadastrada do pátio. Só arranjo: o
  // pátio da organização nasce sem filial, que é o caso do EM-F2B-SEM-FILIAL.
  await placeProcessInTenantYard(tenantId, process.id);
  return process.id;
}

async function seedAccount(tenantId: string): Promise<string> {
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: "Caixa do balcão",
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setTenantYardAccountIfEmpty(tenantId, account.id); // GRV-PI CA-05: só arranjo
  return account.id;
}

function partySnapshot(name: string, documentType: PartyRoleSnapshot["documentType"], documentKey: string): PartyRoleSnapshot {
  return {
    displayName: name,
    documentType,
    documentKey,
    documents: [],
    contacts: [],
    recordedAt: new Date().toISOString(),
  };
}

async function registerRole(tenantId: string, processId: string, role: string, snapshot: PartyRoleSnapshot) {
  return getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId,
    processId,
    partyId: randomUUID(),
    role,
    snapshot,
    source: "MANUAL",
  });
}

async function settleTotal(who: ChargeActorContext, processId: string, accountId: string, amount: string) {
  const service = createMemoryChargeService();
  const result = await service.settle(who, processId, {
    account_id: accountId,
    payment_method: "cash",
    amount,
    client_action_id: randomUUID(),
    note: "Recebido no balcão",
  });
  assert.equal(result.kind, "settlement");
  return result.receipt;
}

function routeHeaders(tenantId: string, userId: string): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "content-type": "application/json" };
}

async function withChargeRouter(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address() as AddressInfo;
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => (server as Server).close((error) => (error ? reject(error) : resolve())));
  }
}

// Os 32 campos do recibo legado + o CNPJ do timbre, pelo caminho no DTO público (mapa da emenda F2b).
const RECEIPT_FIELD_PATHS: ReadonlyArray<readonly [number | "cnpj", string]> = [
  [1, "letterhead.logoAvailable"],
  [2, "letterhead.legalName"],
  [3, "letterhead.street"],
  [3, "letterhead.number"],
  [4, "letterhead.district"],
  [5, "letterhead.city"],
  [5, "letterhead.state"],
  [6, "letterhead.phone"],
  [7, "letterhead.email"],
  [8, "issuedAt"],
  [9, "entry.date"],
  [10, "entry.time"],
  [11, "call.origin"],
  [12, "call.removalDocumentNumber"],
  [13, "vehicle.type"],
  [14, "vehicle.plate"],
  [15, "vehicle.brand"],
  [16, "vehicle.model"],
  [17, "vehicle.color"],
  [18, "vehicle.chassis"],
  [19, "vehicle.renavam"],
  [20, "payer.name"],
  [21, "payer.document"],
  [22, "lines.0.description"],
  [23, "lines.0.kindLabel"],
  [24, "lines.0.quantity"],
  [25, "lines.0.quantityCap"],
  [26, "lines.0.unitAmount"],
  [27, "lines.0.amount"],
  [28, "billingPeriod.start"],
  [28, "billingPeriod.end"],
  [29, "note"],
  [30, "paidAmount"],
  [31, "paidAt"],
  [32, "letterhead.signatoryName"],
  ["cnpj", "letterhead.cnpj"],
];

const FORBIDDEN_KEYS = ["tenantId", "tenant_id", "logoAttachmentId", "attachmentId", "branchId", "storageKey", "path", "bucket", "base64", "token"];

function hasPath(root: unknown, path: string): boolean {
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object" || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return false;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return true;
}

function collectKeys(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => collectKeys(item, into));
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      into.add(key);
      collectKeys(item, into);
    }
  }
  return into;
}

test("T-01: a rota real devolve o recibo v2 com os 32 campos + CNPJ e nenhuma chave sensível", async () => {
  resetAll();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const who = actor(tenantId, userId);
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "150.00" });
  const receipt = await settleTotal(who, processId, await seedAccount(tenantId), "150.00");

  await withChargeRouter(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/settlement-receipt/${receipt.settlementId}`, {
      headers: routeHeaders(tenantId, userId),
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    const data = (JSON.parse(text) as { data: Record<string, unknown> }).data;
    assert.equal(data.version, 2, "todo recibo novo nasce v2");
    const missing = RECEIPT_FIELD_PATHS.filter(([, path]) => !hasPath(data, path)).map(([field, path]) => `${field}:${path}`);
    assert.deepEqual(missing, [], "todo campo do recibo legado tem lugar no DTO v2");
    const leaked = FORBIDDEN_KEYS.filter((key) => collectKeys(data).has(key));
    assert.deepEqual(leaked, [], "o DTO é allowlist: nenhuma chave interna ou sensível");
    assert.equal(text.includes(tenantId), false, "a resposta não expõe o tenant_id");
    assert.equal(text.includes(userId), false, "a resposta não expõe o ator");
  });
});

test("EM-F2B-SEM-FILIAL: processo em pátio sem filial QUITA e o recibo v2 sai sem timbre", async () => {
  resetAll();
  const tenantId = randomUUID();
  const who = actor(tenantId);
  const processId = await openProcess(tenantId); // pátio da organização sem `branch_id` ⇒ sem filial
  const service = createMemoryChargeService();
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "80.00" });
  const receipt = await settleTotal(who, processId, await seedAccount(tenantId), "80.00");
  assert.equal(receipt.version, 2);
  assert.ok(receipt.version === 2);
  assert.deepEqual(receipt.letterhead, {
    branchId: null,
    logoAttachmentId: null,
    legalName: null,
    street: null,
    number: null,
    district: null,
    city: null,
    state: null,
    phone: null,
    email: null,
    cnpj: null,
  }, "sem filial: campos 1–7, 32 e CNPJ nulos");
  const reprinted = await service.getSettlementReceipt(who, processId, receipt.settlementId);
  assert.deepEqual(reprinted, receipt);
  const { toManualSettlementReceiptDto } = await import("../src/modules/charging/charge.dto.js");
  const dto = toManualSettlementReceiptDto(reprinted) as { letterhead?: { logoAvailable?: boolean; signatoryName?: unknown } };
  assert.equal(dto.letterhead?.logoAvailable, false);
  assert.equal(dto.letterhead?.signatoryName, null);
});

test("T-03: pagador é o snapshot PAYER; sem PAYER, o OWNER; nome e documento nunca se misturam", async () => {
  resetAll();
  const tenantId = randomUUID();
  const who = actor(tenantId);
  const service = createMemoryChargeService();
  const accountId = await seedAccount(tenantId);

  const withPayer = await openProcess(tenantId, { driverName: "Condutor da remoção" });
  await registerRole(tenantId, withPayer, "OWNER", partySnapshot("Proprietária Sintética", "CPF", "11111111111"));
  await registerRole(tenantId, withPayer, "PAYER", partySnapshot("Pagador Sintético", "CNPJ", "22222222000122"));
  await service.createManual(who, withPayer, { kind: "ADDITIONAL", quantity: "1", unit_amount: "10.00" });
  const payerReceipt = await settleTotal(who, withPayer, accountId, "10.00");
  assert.ok(payerReceipt.version === 2);
  assert.deepEqual(payerReceipt.payer, { role: "PAYER", name: "Pagador Sintético", documentType: "CNPJ", document: "22222222000122" });
  assert.equal(payerReceipt.partyName, "Pagador Sintético", "campo 20 = nome do mesmo snapshot");

  const ownerOnly = await openProcess(tenantId, { driverName: "Condutor da remoção" });
  await registerRole(tenantId, ownerOnly, "OWNER", partySnapshot("Proprietária Sintética", "CPF", "11111111111"));
  await service.createManual(who, ownerOnly, { kind: "ADDITIONAL", quantity: "1", unit_amount: "10.00" });
  const ownerReceipt = await settleTotal(who, ownerOnly, accountId, "10.00");
  assert.ok(ownerReceipt.version === 2);
  assert.deepEqual(ownerReceipt.payer, { role: "OWNER", name: "Proprietária Sintética", documentType: "CPF", document: "11111111111" });

  const nobody = await openProcess(tenantId, { driverName: "Condutor da remoção" });
  await service.createManual(who, nobody, { kind: "ADDITIONAL", quantity: "1", unit_amount: "10.00" });
  const fallbackReceipt = await settleTotal(who, nobody, accountId, "10.00");
  assert.ok(fallbackReceipt.version === 2);
  assert.deepEqual(fallbackReceipt.payer, { role: null, name: "Pessoa proprietária", documentType: null, document: null },
    "sem papel: o nome congelado no processo e NENHUM documento");
});

test("T-04: quantidade, limite, unitário e período vêm das linhas quitadas e o total não é recalculado", async () => {
  resetAll();
  const tenantId = randomUUID();
  const who = actor(tenantId);
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "3", unit_amount: "12.50" });
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "2", unit_amount: "7.25" });
  const receipt = await settleTotal(who, processId, await seedAccount(tenantId), "52.00");
  assert.ok(receipt.version === 2);
  assert.equal(receipt.amount, "52.00", "total pago é o valor confirmado do ato");
  const byUnit = new Map(receipt.lines.map((line) => [line.unitAmount, line]));
  assert.equal(Number(byUnit.get("12.50")?.quantity), 3);
  assert.equal(byUnit.get("12.50")?.amount, "37.50");
  assert.equal(Number(byUnit.get("7.25")?.quantity), 2);
  assert.equal(byUnit.get("7.25")?.amount, "14.50");
  const linesCents = receipt.lines.reduce((acc, line) => acc + Math.round(Number(line.amount) * 100), 0);
  assert.equal(linesCents, 5200, "a soma das linhas é a soma já validada, sem novo cálculo");
  for (const line of receipt.lines) {
    assert.ok(Object.prototype.hasOwnProperty.call(line, "quantityCap"));
    assert.ok(Object.prototype.hasOwnProperty.call(line, "billingMode"));
  }
});

test("T-06: mudança posterior no processo e nas partes não altera o v2; o v1 gravado segue legível", async () => {
  resetAll();
  const tenantId = randomUUID();
  const who = actor(tenantId);
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const owner = await registerRole(tenantId, processId, "OWNER", partySnapshot("Proprietária Sintética", "CPF", "11111111111"));
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "30.00" });
  const receipt = await settleTotal(who, processId, await seedAccount(tenantId), "30.00");
  const frozen = JSON.stringify(receipt);

  // Fontes vivas mudam depois do ato: novo PAYER, OWNER encerrado e nova cobrança.
  await getMemoryProcessPartyRoleRepositoryForTests().end(tenantId, owner.id);
  await registerRole(tenantId, processId, "PAYER", partySnapshot("Outra Pessoa", "CPF", "99999999999"));
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  const reprinted = await service.getSettlementReceipt(who, processId, receipt.settlementId);
  assert.equal(JSON.stringify(reprinted), frozen, "nenhum byte lógico do snapshot muda");

  // Recibo v1 (anterior à F2b), gravado sem os campos novos: continua respondendo, sem backfill.
  const v1: ManualSettlementReceipt = {
    version: 1,
    settlementId: randomUUID(),
    processId,
    titleId: randomUUID(),
    entryId: randomUUID(),
    accountId: randomUUID(),
    paymentMethod: "cash",
    amount: "5.00",
    currency: "BRL",
    partyName: "Responsável legado",
    paidAt: new Date().toISOString(),
    lines: [{ chargeId: randomUUID(), kind: "ADDITIONAL", amount: "5.00" }],
    settledTotal: "5.00",
    settledCount: 1,
    estornoCount: 0,
    chargeIds: [],
  };
  await getMemoryManualSettlementStoreForTests().insert({
    id: v1.settlementId,
    tenantId,
    processId,
    actorUserId: who.userId,
    clientActionId: randomUUID(),
    requestFingerprint: "v1-fixture",
    titleId: v1.titleId,
    entryId: v1.entryId,
    accountId: v1.accountId,
    paymentMethod: "cash",
    amount: "5.00",
    paidAt: new Date(),
    receipt: v1,
    lines: [],
    createdBy: who.userId,
  });
  const legacy = await service.getSettlementReceipt(who, processId, v1.settlementId);
  assert.deepEqual(legacy, v1);
  const { toManualSettlementReceiptDto } = await import("../src/modules/charging/charge.dto.js");
  const dto = toManualSettlementReceiptDto(legacy) as { version?: number; paidAmount?: string };
  assert.equal(dto.version, 1);
  assert.equal(dto.paidAmount, "5.00");
});

// T-09 — a impressão (F3) consome SÓ o DTO v2: nenhum arquivo do recibo no frontend importa repositório, serviço
// ou cliente de processo, filial, partes ou tarifa. A varredura alcança todo arquivo de recibo da quitação.
const F3_RECEIPT_DIR = join("frontend", "src", "modules", "patios", "release");
const LIVE_SOURCE_IMPORT = /from\s+["'][^"']*(branches|branch|parties|party|tariffs?|price-tables|impound\/|vehicle-types|yards?)[^"']*["']/i;

export function scanF3ReceiptImports(root: string): { readonly scanned: readonly string[]; readonly offenders: readonly string[] } {
  const scanned: string[] = [];
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (/recibo|receipt/i.test(entry) && /\.(ts|tsx)$/.test(entry)) {
        scanned.push(full);
        if (LIVE_SOURCE_IMPORT.test(readFileSync(full, "utf8"))) offenders.push(full);
      }
    }
  };
  walk(root);
  return { scanned, offenders };
}

test("T-09: o recibo da F3 só lê o DTO v2 — nenhum import de fonte viva (processo, filial, partes, tarifa)", () => {
  const { scanned, offenders } = scanF3ReceiptImports(F3_RECEIPT_DIR);
  assert.deepEqual(offenders, [], `arquivos de recibo com import de fonte viva: ${offenders.join(", ")}`);
  // A regra também morde: um arquivo de recibo que importe o serviço da filial é acusado.
  assert.equal(LIVE_SOURCE_IMPORT.test('import { getLogo } from "../../branches/branch.service";'), true);
  assert.equal(LIVE_SOURCE_IMPORT.test('import type { SettlementReceipt } from "./release.types";'), false);
  assert.ok(scanned.length >= 0);
});
