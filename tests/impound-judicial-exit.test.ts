import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { ReleaseChargeState } from "../src/modules/charging/charge.types.js";
import { buildJudicialReleaseTermPayload } from "../src/modules/impound/impound.document.service.js";
import { ImpoundExitService } from "../src/modules/impound/impound.exit.service.js";
import {
  ImpoundError,
  type ImpoundActorContext,
  type ImpoundProcess,
  type ImpoundProcessExitResult,
  type JudicialExitInput,
} from "../src/modules/impound/impound.types.js";

// B-LEG-M01-01b (T-06) - a saída judicial dedicada exige ordem registrada e débito APURADO não zero; a quitação
// é dispensada (debtsSettled:false não bloqueia). M4 (debtCalculated->true) mata o caso de débito zero.
// (T-imp) - o payload do termo é congelado campo a campo e na ordem contra a transcrição do velho (IMPRESSOS-F2).

const TENANT = randomUUID();
const PROCESS = randomUUID();
const MANDADO = randomUUID();

function actor(): ImpoundActorContext {
  return { tenantId: TENANT, userId: randomUUID(), roles: ["manager"], permissions: ["impound:transition", "release:process"] };
}

function process(status: ImpoundProcess["status"] = "ACTIVE_CUSTODY"): ImpoundProcess {
  const now = new Date();
  return {
    id: PROCESS,
    tenantId: TENANT,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status,
    originAuthority: "Autoridade Municipal",
    enteredAt: new Date(now.getTime() - 86_400_000),
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function chargeState(overrides: Partial<ReleaseChargeState> = {}): ReleaseChargeState {
  return {
    debtsSettled: false,
    reconciliationConsistent: true,
    settledTotal: "150.00",
    overAccruedDailyIds: [],
    persistedDailyCount: 5,
    nDueNow: 5,
    nAccrueAtFreeze: 5,
    dailyShortfall: 0,
    exigibleCount: 3,
    enteredAt: new Date(Date.now() - 86_400_000),
    ...overrides,
  };
}

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    court_case_number: "0001234-56.2026.8.26.0100",
    court_name: "1ª Vara Cível",
    officer_name: "Oficial de Justiça",
    officer_functional_id: "12345",
    order_reference: "Mandado 0001234",
    document_id: MANDADO,
    exit_at: new Date().toISOString(),
    ...overrides,
  };
}

function harness(
  state: ReleaseChargeState | undefined,
  totalDueCents: number,
  legacyPaidInFull?: (tenantId: string, processId: string, expectedDailyCount: number) => Promise<boolean>,
) {
  let captured: JudicialExitInput | undefined;
  const repository = {
    async performJudicialExit(input: JudicialExitInput): Promise<ImpoundProcessExitResult> {
      captured = input;
      return {
        process: process(),
        exit: { id: randomUUID(), processId: PROCESS, kind: "JUDICIAL", destinationType: "AUTHORITY", exitAt: input.exitAt } as ImpoundProcessExitResult["exit"],
        termDocumentId: randomUUID(),
      };
    },
  };
  const service = new ImpoundExitService(
    repository,
    async () => state,
    async () => ({ totalDueCents }),
    async () => ({ examined: true, accrued: 0, errors: 0 }),
    legacyPaidInFull ?? (async () => false),
  );
  return { service, captured: () => captured };
}

async function expectError(promise: Promise<unknown>, status: number, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ImpoundError, `esperava ImpoundError, veio ${String(error)}`);
    assert.equal(error.statusCode, status);
    assert.equal(error.reason, reason);
    return true;
  });
}

test("T-06: ordem válida + débito apurado não quitado -> saída com snapshot e saldo aberto exato", async () => {
  const { service, captured } = harness(chargeState(), 15000);
  const result = await service.exitByCourtOrder(actor(), process(), body());
  assert.equal(result.exit.kind, "JUDICIAL");
  assert.ok(result.termDocumentId, "termo emitido na saída");
  const input = captured();
  assert.ok(input, "repositório chamado");
  assert.equal(input!.debtOpenAmount, "150.00", "saldo aberto em centavos exatos, nunca float");
  assert.equal(input!.courtCaseNumber, "0001234-56.2026.8.26.0100");
  assert.equal(input!.officerFunctionalId, "12345");
  assert.equal(input!.orderDocumentId, MANDADO, "o mandado escolhido chega ao repositório");
  const snapshot = input!.debtSnapshot as Record<string, unknown>;
  assert.equal(snapshot.debtsSettled, false, "débito calculado, NÃO quitado");
  assert.equal(snapshot.settledTotal, "150.00");
  assert.equal(Object.hasOwn(snapshot, "overAccruedDailyIds"), false, "snapshot SEM IDs internos");
});

test("T-06: débito apurado igual a zero -> 409 debt_not_calculated (M4 morre aqui)", async () => {
  const { service } = harness(chargeState({ settledTotal: "0.00" }), 0);
  await expectError(service.exitByCourtOrder(actor(), process(), body()), 409, "debt_not_calculated");
});

test("T-06: diária não calculada (dailyShortfall>0) -> 409 charges_missing", async () => {
  const { service } = harness(chargeState({ dailyShortfall: 2 }), 15000);
  await expectError(service.exitByCourtOrder(actor(), process(), body()), 409, "charges_missing");
});

test("T-06: sem linha de cobrança (exigibleCount=0) -> 409 no_charges_posted", async () => {
  const { service } = harness(chargeState({ exigibleCount: 0 }), 15000);
  await expectError(service.exitByCourtOrder(actor(), process(), body()), 409, "no_charges_posted");
});

// G3 P-JUDICIAL-PAGO-NO-ANTIGO — quem pagou TUDO no sistema antigo sai por ordem judicial SEM cobrar de novo:
// zero cobrança lançada (exigibleCount 0) e débito zero deixam de recusar quando o processo é "pago no antigo".
test("G3: pago no antigo (legacyPaidInFull) sai por ordem judicial com saldo 0.00", async () => {
  const { service, captured } = harness(
    chargeState({ exigibleCount: 0, settledTotal: "0.00", persistedDailyCount: 0, nDueNow: 0, nAccrueAtFreeze: 0, debtsSettled: true }),
    0,
    async () => true,
  );
  const result = await service.exitByCourtOrder(actor(), process(), body());
  assert.equal(result.exit.kind, "JUDICIAL");
  const input = captured();
  assert.ok(input, "repositório chamado");
  assert.equal(input!.debtOpenAmount, "0.00", "sem cobrar de novo: saldo aberto zero");
});

// G3 — o escape do "pago no antigo" NÃO dispensa a apuração das diárias (charges_missing continua recusando).
test("G3: pago no antigo NÃO dispensa apuração (dailyShortfall>0 ainda recusa charges_missing)", async () => {
  const { service } = harness(chargeState({ dailyShortfall: 2 }), 15000, async () => true);
  await expectError(service.exitByCourtOrder(actor(), process(), body()), 409, "charges_missing");
});

test("T-06: ledger não apurado (chargeState undefined) -> 409 charges_missing sem mutação", async () => {
  const { service, captured } = harness(undefined, 15000);
  await expectError(service.exitByCourtOrder(actor(), process(), body()), 409, "charges_missing");
  assert.equal(captured(), undefined, "nenhuma escrita sem apuração");
});

test("T-06: ordem ausente -> 400 de parse; JUDICIAL_HOLD/leilão/liberação -> 409 de origem", async () => {
  const { service } = harness(chargeState(), 15000);
  await expectError(service.exitByCourtOrder(actor(), process(), body({ court_case_number: "" })), 400, "required_field");
  await expectError(service.exitByCourtOrder(actor(), process("JUDICIAL_HOLD"), body()), 409, "exit_origin_not_allowed");
  await expectError(service.exitByCourtOrder(actor(), process("AUCTION_ELIGIBLE"), body()), 409, "exit_blocked_by_active_auction");
  await expectError(service.exitByCourtOrder(actor(), process("RELEASE_IN_PROGRESS"), body()), 409, "exit_blocked_by_active_release");
});

test("T-06/M-22: debtsSettled:false com débito>0 segue verde (a dispensa é da quitação, não da apuração)", async () => {
  const { service } = harness(chargeState({ debtsSettled: false }), 15000);
  const result = await service.exitByCourtOrder(actor(), process(), body());
  assert.equal(result.exit.kind, "JUDICIAL");
});

test("B-SAIDA-JUDICIAL-MANDADO: sem document_id -> 422 judicial_order_document_required, nada gravado", async () => {
  const { service, captured } = harness(chargeState(), 15000);
  await expectError(service.exitByCourtOrder(actor(), process(), body({ document_id: undefined })), 422, "judicial_order_document_required");
  assert.equal(captured(), undefined, "sem mandado não chama o repositório");
});

// T-imp — fixture transcrita do velho (IMPRESSOS-F2 §1.1-1.3, variante judicial). Congela campo a campo E a ordem.
const TERM_FIXTURE = {
  title: "TERMO DE LIBERAÇÃO DE VEÍCULO REMOVIDO AO PÁTIO",
  subtitle: "(Liberado por Ordem Judicial)",
  vehiclePlate: "ABC1D23",
  vehicleBrand: "Fiat",
  vehicleModel: "Uno",
  enteredAt: "2026-01-01T10:00:00.000Z",
  officerName: "Oficial de Justiça",
  officerFunctionalId: "12345",
  yardName: "Pátio Central",
  courtCaseNumber: "0001234-56.2026.8.26.0100",
  courtName: "1ª Vara Cível",
  orderReference: "Mandado 0001234",
  amountLabel: "Saldo Devedor: R$ ",
  debtOpenAmount: "150.00",
  dateLabel: "Data da Saída: ",
  exitAt: "2026-01-10T15:30:00.000Z",
  declaration: [
    "Para os devidos fins, DECLARO ter recebido o veículo mencionado nas mesmas condições no momento de seu ",
    "recolhimento, e ainda, declaro ter vistoriado o veículo e constatado não haver qualquer outra situação que",
    "desabone a empresa responsável pela guarda e segurança do veículo.",
    "Em caso de anomalias ou avarias de qualquer espécie no bem, o mesmo deve ser imediatamente relatado para",
    "a empresa responsável pela guarda no momento de sua retirada, sendo que, não feito no momento da retirada,",
    "compreende-se a fidelidade de condições, como no momento de seu recolhimento.",
  ],
  signatureLeft: "Responsável pela Retirada",
  signatureRight: "Responsável pela Entrega",
};

test("T-imp: payload do termo judicial = fixture transcrita, campo a campo e na ordem (M-imp morre aqui)", () => {
  const payload = buildJudicialReleaseTermPayload({
    yardName: "Pátio Central",
    vehiclePlate: "ABC1D23",
    vehicleBrand: "Fiat",
    vehicleModel: "Uno",
    enteredAt: new Date("2026-01-01T10:00:00.000Z"),
    exitAt: new Date("2026-01-10T15:30:00.000Z"),
    courtCaseNumber: "0001234-56.2026.8.26.0100",
    courtName: "1ª Vara Cível",
    officerName: "Oficial de Justiça",
    officerFunctionalId: "12345",
    orderReference: "Mandado 0001234",
    debtOpenAmount: "150.00",
  });
  assert.deepEqual(payload, TERM_FIXTURE, "payload congelado deve igualar a transcrição do velho");
  assert.deepEqual(Object.keys(payload), Object.keys(TERM_FIXTURE), "a ORDEM dos campos é parte do contrato");
});
