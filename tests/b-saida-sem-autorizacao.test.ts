import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryAttachmentRepositoryForTests } from "../src/modules/attachments/attachment.service.js";
import { createChargeServiceWithResolver, createDefaultChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { CLOSED_DESTINATIONS, leavesOwing, parseExitAuthorization, sameNumber } from "../src/modules/impound/impound-exit-authorization.js";
import { ImpoundExitService } from "../src/modules/impound/impound.exit.service.js";
import { judicialMandado } from "./helpers/exit-authorization.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import {
  IMPOUND_EXIT_DESTINATION_TYPES,
  type ExitDocumentKind,
  type ImpoundActorContext,
  type ImpoundProcess,
} from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryReleaseRepositoryForTests } from "../src/modules/release/release.service.js";
import { getMemoryTariffRepositoryForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

// B-SAIDA-SEM-AUTORIZACAO (1ª entrega) — a mesma regra em memória: destino × quitado × o que o documento é. A prova por rede,
// com papel sem bypass e disputas, está em b-saida-sem-autorizacao-db.test.ts.

const KINDS: readonly ExitDocumentKind[] = ["RELEASE_DOCUMENT", "WRITTEN_ORDER", "POLICE_REPORT"];
const said = async (attempt: Promise<unknown>): Promise<string> => {
  try {
    await attempt;
    return "saiu";
  } catch (error) {
    const { statusCode, reason } = error as { statusCode?: number; reason?: string };
    return `${statusCode} ${reason}`;
  }
};

function world(permissions: readonly string[] = ["impound:read", "impound:transition", "release:approve", "impound:allocate"]) {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions } as unknown as ImpoundActorContext;
  return { actor, service: createMemoryImpoundService(), repo: getMemoryImpoundRepositoryForTests(), ledger: getMemoryChargeRepositoryForTests() };
}
type World = ReturnType<typeof world>;

function vehicle(w: World, extra: Partial<ImpoundProcess> = {}): string {
  const now = new Date();
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId: w.actor.tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
    originAuthority: "Órgão", enteredAt: new Date(now.getTime() - 60_000), custodySeqHead: 0, createdAt: now, updatedAt: now, ...extra,
  };
  w.repo.seedProcessForTests(process);
  return process.id;
}
async function charge(w: World, processId: string, paid: boolean): Promise<void> {
  const { tenantId } = w.actor;
  await w.ledger.createManualCharge({ tenantId, processId, kind: "ADDITIONAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
  if (paid) await w.ledger.settleProcess({ tenantId, processId, estornos: [], occurredAt: new Date() });
}
const exit = (w: World, processId: string, body: Record<string, unknown>) =>
  w.service.exitToOtherDestination(w.actor, processId, { destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Saída", ...body });
const due = async (w: World, processId: string) => (await (await createDefaultChargeService()).getPublicSummary(w.actor.tenantId, processId)).totalDueCents;

test("saida em memoria: quem pode sair devendo", () => {
  const owing = IMPOUND_EXIT_DESTINATION_TYPES.flatMap((destinationType) =>
    KINDS.filter((kind) => leavesOwing({ destinationType, authorization: { kind } })).map((kind) => `${destinationType}/${kind}`));
  assert.deepEqual(owing.sort(), [
    "AUTHORITY/WRITTEN_ORDER", "OTHER/WRITTEN_ORDER", "REPAIR/WRITTEN_ORDER", "SAME_TENANT_YARD/WRITTEN_ORDER", "THEFT_REPORT/POLICE_REPORT", "THEFT_REPORT/WRITTEN_ORDER",
  ]);
  assert.deepEqual(Object.keys(CLOSED_DESTINATIONS), ["REPAIR"]);
});

test("saida em memoria: a forma do pedido", () => {
  const body = { document_id: randomUUID(), authority_reference: "N 1", issuer_name: "Quem", issuer_body: "Órgão" };
  const outcome = (destination: "OTHER" | "THEFT_REPORT", extra: Record<string, unknown>) => {
    try {
      return parseExitAuthorization({ ...body, ...extra }, destination).kind;
    } catch (error) {
      return (error as { reason?: string }).reason;
    }
  };
  for (const kind of KINDS) {
    assert.equal(outcome("OTHER", { document_kind: kind }), kind === "POLICE_REPORT" ? "exit_document_kind_mismatch" : kind);
    assert.equal(outcome("THEFT_REPORT", { document_kind: kind }), kind === "POLICE_REPORT" ? kind : "exit_document_kind_mismatch");
  }
  assert.equal(outcome("OTHER", { document_kind: "WRITTEN_ORDER", issuer_name: " -- " }), "order_issuer_required");
  assert.equal(outcome("OTHER", { document_kind: "WRITTEN_ORDER", issuer_name: "a".repeat(161) }), "invalid_field");
  assert.equal(outcome("THEFT_REPORT", { document_kind: "POLICE_REPORT", issuer_body: undefined }), "police_report_station_required");
  assert.equal(outcome("OTHER", { authority_reference: " " }), "authority_reference_required");
  assert.equal(outcome("OTHER", { document_id: undefined }), "release_document_required");
  assert.deepEqual(
    [["BO 12.3/26", "bo-123/26"], ["12", "1 2"], ["12", "123"], ["12", null], ["12", " "]].map(([left, right]) => sameNumber(left!, [right])),
    [true, true, false, false, false]);
});

test("saida em memoria: destino por documento, quitado e devendo", async () => {
  for (const destination_type of ["AUTHORITY", "OTHER", "THEFT_REPORT"] as const) {
    for (const document_kind of KINDS) {
      for (const paid of [true, false]) {
        const w = world();
        const processId = vehicle(w);
        await charge(w, processId, paid);
        const result = await said(exit(w, processId, { ...(await authorizedExit(w.actor, processId)), destination_type, document_kind }));
        const matches = (destination_type === "THEFT_REPORT") === (document_kind === "POLICE_REPORT");
        const expected = !matches ? "422 exit_document_kind_mismatch" : paid || document_kind !== "RELEASE_DOCUMENT" ? "saiu" : "409 exit_debts_unsettled";
        const label = `${destination_type} · ${document_kind} · ${paid ? "pago" : "devendo"}`;
        assert.equal(result, expected, label);
        const [act] = [...(w.repo as unknown as { processExits: Map<string, { debtOpenAmount?: string; authorization?: { kind: string } }> }).processExits.values()];
        assert.deepEqual([act?.debtOpenAmount, act?.authorization?.kind], expected === "saiu" ? [paid ? "0.00" : "150.00", document_kind] : [undefined, undefined], label);
      }
    }
  }
  const w = world();
  const bare = vehicle(w);
  assert.equal(await said(exit(w, bare, { ...(await authorizedExit(w.actor, bare)), document_kind: "RELEASE_DOCUMENT" })), "409 exit_no_charges_posted");
});

test("T-G01: diária gratuita conta como lançada e permite saída com documento de liberação", async () => {
  const w = world();
  const { tenantId } = w.actor;
  const now = new Date();
  const profileId = randomUUID();
  const processId = vehicle(w, { enteredAt: new Date(now.getTime() - 25 * 3600_000), profileId });
  w.ledger.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  const service = createChargeServiceWithResolver(async () => ({ id: randomUUID(), unitPrice: 0, currency: "BRL" }) as never);
  assert.deepEqual(await service.accrueProcess(tenantId, processId, now), { examined: true, accrued: 1, errors: 0 });
  assert.equal(await due(w, processId), 0);
  assert.equal((await service.getReleaseChargeState(tenantId, processId, now))?.debtsSettled, true);
  assert.equal(await said(exit(w, processId, {
    ...(await authorizedExit(w.actor, processId)), document_kind: "RELEASE_DOCUMENT", confirmed_debt_amount: "0.00",
  })), "saiu");
});

test("saida em memoria: quem, qual documento, duas pessoas e boletim da apreensao", async () => {
  const operator = world(["impound:read", "impound:transition", "release:process"]);
  const his = vehicle(operator);
  for (const destination_type of IMPOUND_EXIT_DESTINATION_TYPES) {
    assert.equal(await said(exit(operator, his, { ...(await authorizedExit(operator.actor, his)), destination_type })), "403 exit_authorization_required", destination_type);
  }

  const w = world();
  const [mine, other] = [vehicle(w, { incidentReportNumber: "BO 77-1/2026" }), vehicle(w)];
  const good = await authorizedExit(w.actor, mine);
  assert.equal(await said(exit(w, mine, { ...good, document_id: (await authorizedExit(w.actor, other)).document_id })), "422 release_document_required");
  assert.equal(await said(exit(w, mine, { ...good, destination_type: "REPAIR" })), "409 repair_uses_release_flow");
  assert.equal(await said(exit(w, mine, { ...good, destination_type: "SAME_TENANT_YARD" })), "400 required_field", "troca de pátio pede destino e vaga");
  const report = { ...(await authorizedExit(w.actor, mine, undefined, "POLICE_REPORT")), destination_type: "THEFT_REPORT" };
  assert.equal(await said(exit(w, mine, { ...report, authority_reference: "bo 7712026" })), "422 police_report_is_seizure_number");
  getMemoryReleaseRepositoryForTests().setLegacyBilledPeriodForTests(w.actor.tenantId, mine, { legacyMapped: false, checkedBy: [w.actor.userId] });
  assert.equal(await said(exit(w, mine, report)), "409 release_second_person_required");
  assert.equal(await said(exit(w, mine, { ...report, same_person_reason: "Só eu no plantão" })), "saiu");
  await assert.rejects(getMemoryAttachmentRepositoryForTests().deleteAttachment(w.actor.tenantId, report.document_id), (error: unknown) =>
    (error as { reason?: string }).reason === "attachment_supports_release");
});

test("saida em memoria: guincho que subiu conta, vira cobranca uma vez e entra no ato", async () => {
  for (const kind of ["RELEASE_DOCUMENT", "WRITTEN_ORDER"] as const) {
    const w = world();
    const { tenantId } = w.actor;
    const processId = vehicle(w);
    const serviceCatalogId = randomUUID();
    const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
    await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: table.id, serviceCatalogId, name: "Guincho", unitPrice: 260, currency: "BRL", origin: "test", status: "active" });
    await w.ledger.createRemovalCharge({
      tenantId, processId, clientActionId: randomUUID(), serviceCatalogId, description: "Guincho", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: new Date(),
    } as never);
    await w.ledger.settleProcess({ tenantId, processId, estornos: [], occurredAt: new Date() });
    const body = { ...(await authorizedExit(w.actor, processId)), document_kind: kind };
    if (kind === "RELEASE_DOCUMENT") {
      for (const attempt of [1, 2]) {
        assert.equal(await said(exit(w, processId, body)), "409 exit_debts_unsettled", `tentativa ${attempt}`);
        assert.equal(await due(w, processId), 6_000, "uma vez só");
      }
      await w.ledger.settleProcess({ tenantId, processId, estornos: [], occurredAt: new Date() });
      assert.equal(await said(exit(w, processId, body)), "saiu");
    } else {
      assert.equal((await exit(w, processId, body)).exit.debtOpenAmount, "60.00");
      assert.equal(await due(w, processId), 6_000);
    }
  }
});

test("saida em memoria: a vaga nao troca o patio, e os motivos de hoje vem antes", async () => {
  const w = world();
  const { tenantId, userId } = w.actor;
  const yards = getMemoryYardRepositoryForTests();
  const place = async (name: string) => {
    const yard = await yards.createYard({ tenantId, name, address: "Rua", timezone: "America/Sao_Paulo" });
    const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q" });
    const spots = await Promise.all(["1", "2"].map((code) => yards.createSpot({ tenantId, areaId: area.id, code })));
    return { id: yard.id, spots: spots.map((spot) => spot.id) };
  };
  const [here, there] = [await place("Aqui"), await place("Lá")];
  const id = vehicle(w, { yardId: here.id });
  const neighbour = vehicle(w, { yardId: here.id });
  await yards.allocate({ tenantId, spotId: here.spots[0]!, processId: id, actorId: userId });
  await yards.allocate({ tenantId, spotId: here.spots[1]!, processId: neighbour, actorId: userId });
  const move = (from: string, to: string) => said(w.service.moveSpot(w.actor, id, { from_spot_id: from, to_spot_id: to }));
  assert.equal(await move(here.spots[1]!, there.spots[0]!), "409 spot_process_mismatch");
  assert.equal(await move(here.spots[0]!, there.spots[0]!), "409 yard_transfer_unavailable");
  assert.deepEqual([(await yards.findSpotById(tenantId, there.spots[0]!))?.status, (await yards.findSpotById(tenantId, here.spots[0]!))?.currentProcessId], ["FREE", id]);
  const towing = vehicle(w, { yardId: here.id, status: "IN_REMOVAL", enteredAt: undefined });
  assert.equal(await said(w.service.assignSpot(w.actor, towing, { spot_id: there.spots[0]! })), "saiu", "em remoção, corrige o pátio");
  const gone = vehicle(w, { yardId: there.id, status: "TRANSFERRED_OUT" });
  assert.equal(await said(w.service.assignSpot(w.actor, gone, { spot_id: there.spots[1]! })), "409 process_left_yard");
});

// Saída judicial: o saldo gravado no ato e no termo é o lido na hora de gravar, não o da conferência que veio antes.
test("saida em memoria: lancamento confirmado entre a leitura e a saida judicial entra no ato e no termo", async () => {
  const w = world(["impound:read", "impound:transition", "release:process"]);
  const processId = vehicle(w);
  await charge(w, processId, false);
  const charges = await createDefaultChargeService();
  const service = new ImpoundExitService(
    w.repo,
    (tenantId, id, now) => charges.getReleaseChargeState(tenantId, id, now),
    async (tenantId, id) => {
      const read = await charges.getPublicSummary(tenantId, id);
      await charge(w, processId, false); // alguém confirma outra cobrança logo depois desta leitura
      return read;
    },
    (tenantId, id, now, actorId) => charges.accrueProcess(tenantId, id, now, actorId),
  );
  const process = (await w.repo.findProcessById(w.actor.tenantId, processId))!;
  const result = await service.exitByCourtOrder(w.actor, process, {
    court_case_number: "0001", court_name: "Vara", officer_name: "Oficial", officer_functional_id: "F-1", order_reference: "Ordem 1",
    ...(await judicialMandado(w.actor, processId)), exit_at: new Date().toISOString(),
  });
  assert.equal(result.exit.debtOpenAmount, "300.00", "o ato leva a cobrança confirmada no meio do caminho");
  const { getMemoryImpoundDocumentRepositoryForTests } = await import("../src/modules/impound/impound.document.service.js");
  const term = await getMemoryImpoundDocumentRepositoryForTests().listDocumentsForProcess(w.actor.tenantId, processId);
  assert.equal((term.find((doc) => doc.documentType === "JUDICIAL_RELEASE_TERM")!.payload as { debtOpenAmount: string }).debtOpenAmount, "300.00", "o termo diz o mesmo valor");
});

// O que a pessoa confirma é o que fica gravado: valor diferente do conferido não grava saída nenhuma.
test("saida em memoria: valor conferido diferente do apurado nao grava a saida e o extrato mostra o novo", async () => {
  const w = world();
  const { tenantId } = w.actor;
  const processId = vehicle(w);
  const serviceCatalogId = randomUUID();
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: table.id, serviceCatalogId, name: "Guincho", unitPrice: 260, currency: "BRL", origin: "test", status: "active" });
  await w.ledger.createRemovalCharge({
    tenantId, processId, clientActionId: randomUUID(), serviceCatalogId, description: "Guincho", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: new Date(),
  } as never);
  await w.ledger.settleProcess({ tenantId, processId, estornos: [], occurredAt: new Date() });
  const body = { ...(await authorizedExit(w.actor, processId)), document_kind: "WRITTEN_ORDER" };
  assert.equal(await said(exit(w, processId, { ...body, confirmed_debt_amount: "abc" })), "400 confirmed_debt_amount_invalid");
  assert.equal(await said(exit(w, processId, { ...body, confirmed_debt_amount: "0.00" })), "409 exit_debt_changed");
  assert.equal((await w.repo.findProcessById(tenantId, processId))!.status, "ACTIVE_CUSTODY");
  assert.equal(await due(w, processId), 6_000, "o extrato mostra o valor novo");
  assert.equal((await exit(w, processId, { ...body, confirmed_debt_amount: "60" })).exit.debtOpenAmount, "60.00");

  const j = world(["impound:read", "impound:transition", "release:process"]);
  const judicialId = vehicle(j);
  await charge(j, judicialId, false);
  const judicial = async (confirmed: string) => said(j.service.exitByCourtOrder(j.actor, judicialId, {
    court_case_number: "0001", court_name: "Vara", officer_name: "Oficial", officer_functional_id: "F-1", order_reference: "Ordem 1",
    ...(await judicialMandado(j.actor, judicialId)), exit_at: new Date().toISOString(), confirmed_debt_amount: confirmed,
  }));
  assert.equal(await judicial("100.00"), "409 exit_debt_changed");
  assert.equal((await j.repo.findProcessById(j.actor.tenantId, judicialId))!.status, "ACTIVE_CUSTODY");
  assert.equal(await judicial("150.00"), "saiu");
});
