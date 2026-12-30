import { recipientForStart } from "./helpers/release-recipient-start.js";
// CA-TP-17: chamada HTTP de início, inclusive a recusa por valor confirmado desatualizado.
import assert from "node:assert/strict";
import { signAccessToken } from "../src/modules/auth/index.js";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createDefaultChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

test("T-TP-17 M: troca e recusa por valor confirmado não lançam guincho", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização" });
  const user = core.createUser({ tenantId: tenant.id, name: "Gestão", email: "gestao@example.test", roles: ["tenant_admin"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const yards = getMemoryYardRepositoryForTests();
    const place = async (name: string) => {
      const yard = await yards.createYard({ tenantId: tenant.id, name, address: "Rua", timezone: "America/Sao_Paulo" });
      const area = await yards.createArea({ tenantId: tenant.id, yardId: yard.id, kind: "BLOCK", name: "Q" });
      const spot = await yards.createSpot({ tenantId: tenant.id, areaId: area.id, code: "1" });
      return { yard, spot };
    };
    const from = await place("Origem");
    const to = await place("Destino");
    const secondTo = await place("Destino 2");
    const ledger = getMemoryChargeRepositoryForTests();
    const measured: Array<{ status: number; reason: string | undefined; adjustments: number; due: number }> = [];
    for (const confirmed of [undefined, "1.00"]) {
      const target = confirmed === undefined ? to : secondTo;
      const now = new Date();
      const processId = randomUUID();
      getMemoryImpoundRepositoryForTests().seedProcessForTests({
        id: processId, tenantId: tenant.id, yardId: from.yard.id, vehicleUnidentified: false, profileId: randomUUID(),
        status: "ACTIVE_CUSTODY", originAuthority: "Órgão", enteredAt: new Date(now.getTime() - 60_000),
        custodySeqHead: 0, createdAt: now, updatedAt: now,
      });
      const serviceCatalogId = randomUUID();
      const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId: tenant.id, name: `Tabela ${processId}`, currency: "BRL", version: 1, status: "published" });
      await getMemoryTariffRepositoryForTests().create({ tenantId: tenant.id, priceTableId: table.id, serviceCatalogId, name: "Guincho", unitPrice: 260, currency: "BRL", origin: "test", status: "active" });
      await ledger.createRemovalCharge({ tenantId: tenant.id, processId, clientActionId: randomUUID(), serviceCatalogId,
        description: "Guincho", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: now } as never);
      await ledger.settleProcess({ tenantId: tenant.id, processId, estornos: [], occurredAt: now });
      const response = await fetch(`${base}/api/v1/impound-processes/${processId}/exits`, {
        method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id,
          "x-role": "tenant_admin", "x-permissions": "impound:read,impound:transition,release:approve" },
        body: JSON.stringify({ ...(await authorizedExit({ tenantId: tenant.id }, processId)), destination_type: "SAME_TENANT_YARD",
          destination_yard_id: target.yard.id, destination_spot_id: target.spot.id, exit_at: new Date().toISOString(), reason: "Mudança de pátio",
          ...(confirmed === undefined ? {} : { confirmed_debt_amount: confirmed }) }),
      });
      const body = await response.json() as { error?: { reason?: string } };
      const lines = await ledger.listCharges({ tenantId: tenant.id, processId });
      measured.push({ status: response.status, reason: body.error?.reason,
        adjustments: lines.filter((line) => line.kind === "ADJUSTMENT").length,
        due: (await (await createDefaultChargeService()).getPublicSummary(tenant.id, processId)).totalDueCents });
    }
    assert.deepEqual(measured, [
      { status: 201, reason: undefined, adjustments: 0, due: 0 },
      { status: 409, reason: "exit_debt_changed", adjustments: 0, due: 0 },
    ]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetYardRuntimeForTests();
  }
});

// Preparação da recusa: a troca não inclui guincho, mas as outras saídas continuam incluindo.
// Controle unitário complementar; não substitui o T-TP-17 pela rota.
test("recusa em memória: guincho somente quando explicitamente solicitado", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
  try {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const yard = await getMemoryYardRepositoryForTests().createYard({
      tenantId, name: "Origem", address: "Rua", timezone: "America/Sao_Paulo",
    });
    const ledger = getMemoryChargeRepositoryForTests();
    const repo = getMemoryImpoundRepositoryForTests();
    const serviceCatalogId = randomUUID();
    const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
    await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: table.id, serviceCatalogId, name: "Guincho", unitPrice: 260, currency: "BRL", origin: "test", status: "active" });
    const outcomes = [];
    for (const includeRemoval of [false, true]) {
      const now = new Date();
      const processId = randomUUID();
      repo.seedProcessForTests({
        id: processId, tenantId, yardId: yard.id, vehicleUnidentified: false, profileId: randomUUID(),
        status: "ACTIVE_CUSTODY", originAuthority: "Órgão", enteredAt: new Date(now.getTime() - 60_000),
        custodySeqHead: 0, createdAt: now, updatedAt: now,
      });
      await ledger.createRemovalCharge({ tenantId, processId, clientActionId: randomUUID(), serviceCatalogId,
        description: "Guincho", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: now } as never);
      await ledger.settleProcess({ tenantId, processId, estornos: [], occurredAt: now });
      await repo.postRefusedExitDebt({ tenantId, processId, actorId, occurredAt: now, includeRemoval });
      const lines = await ledger.listCharges({ tenantId, processId });
      outcomes.push({ adjustments: lines.filter((line) => line.kind === "ADJUSTMENT").length,
        due: (await (await createDefaultChargeService()).getPublicSummary(tenantId, processId)).totalDueCents });
    }
    assert.deepEqual(outcomes, [{ adjustments: 0, due: 0 }, { adjustments: 1, due: 6000 }]);
  } finally {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetPriceTableRuntimeForTests();
    resetTariffRuntimeForTests();
    resetYardRuntimeForTests();
  }
});

// T-TP-01/03/04 M: exercita a rota, a autorização e a ocupação.
test("T-TP-01/02/03/04/07/14 M: início exige documento e preserva a passagem", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização" });
  const foreignTenant = core.createTenant({ name: "Outra organização" });
  const user = core.createUser({ tenantId: tenant.id, name: "Gestão", email: "gestao@example.test", roles: ["tenant_admin"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const yards = getMemoryYardRepositoryForTests();
    const place = async (tenantId: string, name: string) => {
      const yard = await yards.createYard({ tenantId, branchId: randomUUID(), name, address: "Rua", timezone: "America/Sao_Paulo" });
      const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q" });
      const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "1" });
      return { yard, spot };
    };
    const from = await place(tenant.id, "Origem");
    const to = await place(tenant.id, "Destino");
    const inactive = await place(tenant.id, "Inativo");
    const other = await place(tenant.id, "Outro");
    const foreign = await place(foreignTenant.id, "Externo");
    await yards.updateYard({ tenantId: tenant.id, yardId: inactive.yard.id, active: false });
    const repo = getMemoryImpoundRepositoryForTests();
    const now = new Date();
    const enteredAt = new Date(now.getTime() - 60_000);
    const processId = randomUUID();
    const profileId = randomUUID();
    const dailyServiceCatalogId = randomUUID();
    getMemoryChargeRepositoryForTests().setProfileForTests(tenant.id, profileId, {
      scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId,
    });
    const table = await getMemoryPriceTableRepositoryForTests().create({
      tenantId: tenant.id, name: "Tabela de diárias", currency: "BRL", version: 1, status: "published",
    });
    await getMemoryTariffRepositoryForTests().create({ tenantId: tenant.id, priceTableId: table.id,
      serviceCatalogId: dailyServiceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 100, currency: "BRL", origin: "test", status: "active" });
    repo.seedProcessForTests({ id: processId, tenantId: tenant.id, yardId: from.yard.id, vehicleUnidentified: false,
      profileId, status: "ACTIVE_CUSTODY", originAuthority: "Órgão", enteredAt,
      custodySeqHead: 0, createdAt: now, updatedAt: now });
    await repo.assignSpotAtomic({ tenantId: tenant.id, processId, spotId: from.spot.id, actorId: user.id, occurredAt: now });
    const authorization = await authorizedExit({ tenantId: tenant.id }, processId);
    const post = async (destinationYardId: string, destinationSpotId: string, overrides: Record<string, unknown> = {}, permissions = "impound:read,impound:transition,release:approve") => {
      const response = await fetch(`${base}/api/v1/impound-processes/${processId}/exits`, {
        method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id,
          "x-role": "tenant_admin", "x-permissions": permissions },
        body: JSON.stringify({ ...authorization, destination_type: "SAME_TENANT_YARD", destination_yard_id: destinationYardId,
          destination_spot_id: destinationSpotId, exit_at: new Date().toISOString(), reason: "Mudança de pátio", ...overrides }),
      });
      const body = await response.json() as { error?: { reason?: string } };
      return [response.status, body.error?.reason] as const;
    };
    // T-TP-02 M: quem transiciona mas nao aprova nao pode iniciar.
    assert.deepEqual(await post(to.yard.id, to.spot.id, {}, "impound:read,impound:transition"), [403, "exit_authorization_required"]);
    assert.equal((await yards.findSpotById(tenant.id, from.spot.id))?.currentProcessId, processId);
    assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.status, "FREE");
    assert.equal((await repo.findProcessById(tenant.id, processId))?.yardId, from.yard.id);
    const invalid = [
      { yard: from.yard.id, spot: from.spot.id, expected: [422, "destination_yard_invalid"] },
      { yard: inactive.yard.id, spot: inactive.spot.id, expected: [404, "destination_yard_not_found"] },
      { yard: foreign.yard.id, spot: foreign.spot.id, expected: [404, "destination_yard_not_found"] },
      { yard: to.yard.id, spot: other.spot.id, expected: [400, "destination_spot_yard_mismatch"] },
    ] as const;
    for (const row of invalid) {
      assert.deepEqual(await post(row.yard, row.spot), row.expected);
      assert.equal((await yards.findSpotById(tenant.id, from.spot.id))?.currentProcessId, processId);
      assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.status, "FREE");
      assert.equal((await repo.findProcessById(tenant.id, processId))?.yardId, from.yard.id);
    }
    for (const [overrides, expected] of [
      [{ destination_yard_id: undefined }, [400, "required_field"]],
      [{ destination_spot_id: undefined }, [400, "required_field"]],
      [{ document_id: undefined }, [422, "release_document_required"]],
      [{ authority_reference: " " }, [422, "authority_reference_required"]],
      [{ document_kind: "POLICE_REPORT" }, [422, "exit_document_kind_mismatch"]],
    ] as const) {
      assert.deepEqual(await post(to.yard.id, to.spot.id, overrides), expected);
      assert.equal((await yards.findSpotById(tenant.id, from.spot.id))?.currentProcessId, processId);
      assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.status, "FREE");
    }
    const { getMemoryReleaseRepositoryForTests } = await import("../src/modules/release/release.service.js");
    getMemoryReleaseRepositoryForTests().setLegacyBilledPeriodForTests(tenant.id, processId, { legacyMapped: false, checkedBy: [user.id] });
    assert.deepEqual(await post(to.yard.id, to.spot.id), [409, "release_second_person_required"]);
    assert.equal((await yards.findSpotById(tenant.id, from.spot.id))?.currentProcessId, processId);
    assert.deepEqual(await post(to.yard.id, to.spot.id, { same_person_reason: "Somente uma pessoa no plantão" }), [201, undefined]);
    assert.equal((await yards.findSpotById(tenant.id, from.spot.id))?.status, "FREE");
    assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.currentProcessId, processId);
    const after = await repo.findProcessById(tenant.id, processId);
    assert.equal(after?.yardId, from.yard.id);
    assert.equal(after?.status, "ACTIVE_CUSTODY");
    assert.equal(after?.enteredAt?.getTime(), enteredAt.getTime());
    const events = await repo.listEvents(tenant.id, processId);
    assert.equal(events.filter((event) => event.type === "YARD_TRANSFER" &&
      (event.payload as { phase?: string }).phase === "started").length, 1);
    // T-TP-07 M (parcial): as portas de vaga e outro início recusam em trajeto.
    assert.deepEqual(await post(to.yard.id, other.spot.id, { same_person_reason: "Somente uma pessoa no plantão" }), [409, "yard_transfer_in_transit"]);
    for (const [method, suffix, body] of [
      ["POST", "spot", { spot_id: other.spot.id }],
      ["DELETE", "spot", { spot_id: to.spot.id }],
      ["POST", "spot/move", { from_spot_id: to.spot.id, to_spot_id: other.spot.id }],
    ] as const) {
      const blocked = await fetch(`${base}/api/v1/impound-processes/${processId}/${suffix}`, {
        method, headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id,
          "x-role": "tenant_admin", "x-permissions": "impound:read,impound:allocate,impound:transition,release:approve" },
        body: JSON.stringify(body),
      });
      const blockedBody = await blocked.json() as { error?: { reason?: string } };
      assert.deepEqual([blocked.status, blockedBody.error?.reason], [409, "yard_transfer_in_transit"], `${method} ${suffix}`);
      assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.currentProcessId, processId);
      assert.equal((await yards.findSpotById(tenant.id, other.spot.id))?.status, "FREE");
    }
    const startRelease = await fetch(`${base}/api/v1/impound-processes/${processId}/release/start`, {
      method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id,
        "x-role": "tenant_admin", "x-permissions": "impound:read,impound:transition,release:process" }, body: JSON.stringify(recipientForStart),
    });
    const startBody = await startRelease.json() as { error?: { reason?: string } };
    assert.deepEqual([startRelease.status, startBody.error?.reason], [409, "yard_transfer_in_transit"]);
    assert.equal((await repo.findProcessById(tenant.id, processId))?.status, "ACTIVE_CUSTODY");
    assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.currentProcessId, processId);
    // T-TP-14 M complementar: o documento usado continua retido pela troca.
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["tenant_admin"] });
    const erase = await fetch(`${base}/api/v1/attachments/${authorization.document_id}`, {
      method: "DELETE", headers: { authorization: `Bearer ${token}` },
    });
    const eraseBody = await erase.json() as { error?: { reason?: string } };
    assert.deepEqual([erase.status, eraseBody.error?.reason], [409, "attachment_supports_release"]);
    const { getMemoryAttachmentRepositoryForTests } = await import("../src/modules/attachments/attachment.service.js");
    assert.ok(await getMemoryAttachmentRepositoryForTests().findById(tenant.id, authorization.document_id));

    // T-TP-08/09/11/12 M: chegada, cancelamento e lista pela rota.
    const { getMemoryAuthorityRemovalRepositoryForTests } = await import("../src/modules/authority/authority-removal.runtime.js");
    const removals = getMemoryAuthorityRemovalRepositoryForTests();
    const movedCalls: unknown[] = [];
    const moveCalls = removals.moveOpenCallsToYard.bind(removals);
    removals.moveOpenCallsToYard = (...args) => { movedCalls.push(args); return moveCalls(...args); };
    const serviceOrderId = randomUUID();
    repo.seedProcessForTests({ ...(await repo.findProcessById(tenant.id, processId))!, serviceOrderId });
    const api = async (method: string, path: string, payload?: unknown, permissions = "impound:read,impound:transition,release:approve") => {
      const response = await fetch(`${base}/api/v1/impound-processes${path}`, {
        method, headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "tenant_admin", "x-permissions": permissions },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      const body = await response.json() as { data?: any; error?: { reason?: string; details?: { current?: unknown } } };
      return { status: response.status, body, why: [response.status, body.error?.reason] };
    };
    const [listed, ...others] = (await api("GET", "/yard-transfers?status=in_transit")).body.data;
    assert.equal(others.length, 0);
    assert.deepEqual([listed.processId, listed.fromYardName, listed.toYardName, listed.toSpotId], [processId, "Origem", "Destino", to.spot.id]);
    assert.equal("debtOpenAmount" in listed, false);
    assert.equal((await api("GET", `/${processId}`)).body.data.yardTransfer.id, listed.id);
    const path = `/${processId}/yard-transfers/${listed.id}`;
    assert.equal((await api("POST", `${path}/receive`, { plate_confirmed: true }, "impound:read,release:approve")).status, 403);
    assert.equal((await api("POST", `${path}/cancel`, { reason: "Viagem cancelada" }, "impound:read,impound:transition")).status, 403);
    assert.deepEqual((await api("POST", `${path}/receive`, {})).why, [422, "plate_confirmation_required"]);
    assert.deepEqual((await api("POST", `${path}/cancel`, { reason: "abc" })).why, [422, "cancel_reason_required"]);
    assert.deepEqual((await api("POST", `/${processId}/yard-transfers/${randomUUID()}/receive`, { plate_confirmed: true })).why, [404, "not_found"]);
    assert.equal((await repo.findProcessById(tenant.id, processId))?.yardId, from.yard.id);
    // J1-3: a pessoa conferiu a placa anterior. A correção veio antes de Confirmar chegada.
    repo.seedProcessForTests({ ...(await repo.findProcessById(tenant.id, processId))!, vehiclePlate: "ABC1D24" });
    const stale = await api("POST", `${path}/receive`, {
      plate_confirmed: true, confirmed_plate: null, confirmed_spot_id: to.spot.id, confirmed_spot_code: "1",
      client_action_id: randomUUID(), divergence_note: "Retrovisor quebrado",
    });
    assert.deepEqual(stale.why, [409, "yard_transfer_arrival_changed"], JSON.stringify(stale.body));
    assert.deepEqual(stale.body.error?.details?.current, {
      vehiclePlate: "ABC1D24", toSpotId: to.spot.id, toSpotCode: "1", available: true,
    });
    assert.equal((await repo.findProcessById(tenant.id, processId))?.yardId, from.yard.id);
    assert.equal((await repo.findYardTransfer(tenant.id, processId, listed.id))?.status, "IN_TRANSIT");
    assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.currentProcessId, processId);
    const confirmed = {
      plate_confirmed: true, confirmed_plate: "ABC1D24", confirmed_spot_id: to.spot.id, confirmed_spot_code: "1",
      client_action_id: randomUUID(),
    };
    await yards.updateSpot({ tenantId: tenant.id, spotId: to.spot.id, code: "2" });
    const changedSpot = await api("POST", `${path}/receive`, confirmed);
    assert.deepEqual(changedSpot.why, [409, "yard_transfer_arrival_changed"]);
    assert.deepEqual(changedSpot.body.error?.details?.current, {
      vehiclePlate: "ABC1D24", toSpotId: to.spot.id, toSpotCode: "2", available: true,
    });
    await yards.vacate({ tenantId: tenant.id, spotId: to.spot.id, expectedProcessId: processId });
    const lostReservation = await api("POST", `${path}/receive`, { ...confirmed, confirmed_spot_code: "2" });
    assert.deepEqual(lostReservation.why, [409, "yard_transfer_arrival_changed"]);
    assert.deepEqual(lostReservation.body.error?.details?.current, {
      vehiclePlate: "ABC1D24", toSpotId: to.spot.id, toSpotCode: "2", available: false,
    });
    assert.equal((await repo.findProcessById(tenant.id, processId))?.yardId, from.yard.id);
    assert.equal((await repo.findYardTransfer(tenant.id, processId, listed.id))?.status, "IN_TRANSIT");
    await yards.allocate({ tenantId: tenant.id, spotId: to.spot.id, processId });
    await yards.updateSpot({ tenantId: tenant.id, spotId: to.spot.id, code: "1" });

    const restriction = await repo.createLegalRestriction({ tenantId: tenant.id, processId, type: "RENAJUD", reason: "Restrição de trânsito",
      origin: "MANUAL", validFrom: new Date(Date.now() - 60_000), createdBy: user.id } as never);
    assert.deepEqual((await api("POST", `${path}/receive`, confirmed)).why, [409, "exit_blocked_by_renajud"]);
    assert.equal((await api("GET", "/yard-transfers")).body.data.length, 1, "a chegada recusada não fecha a troca");
    assert.deepEqual(movedCalls, []);
    // O cancelamento passa com a restrição; o veículo fica na saída, sem vaga.
    const cancelled = await api("POST", `${path}/cancel`, { reason: "Viagem cancelada" }, "impound:read,release:approve,charging:read");
    assert.deepEqual([cancelled.status, cancelled.body.data.status, cancelled.body.data.cancelReason], [200, "CANCELLED", "Viagem cancelada"]);
    assert.equal("debtOpenAmount" in cancelled.body.data, true, "controle: quem vê valores recebe a dívida do início");
    assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.status, "FREE");
    assert.equal((await yards.findSpotById(tenant.id, from.spot.id))?.status, "FREE");
    assert.equal((await repo.findProcessById(tenant.id, processId))?.yardId, from.yard.id);
    for (const [step, payload] of [["receive", confirmed], ["cancel", { reason: "Viagem cancelada" }]] as const) {
      assert.deepEqual((await api("POST", `${path}/${step}`, payload)).why, [409, "yard_transfer_closed"]);
    }
    assert.deepEqual((await api("GET", "/yard-transfers")).body.data, []);
    assert.equal("yardTransfer" in (await api("GET", `/${processId}`)).body.data, false);

    // Sem a restrição, uma nova troca chega: só então o processo muda de pátio, e o chamado vai junto.
    await repo.updateLegalRestriction({ tenantId: tenant.id, processId, restrictionId: restriction.id, validTo: new Date(), closureReason: "Baixada", updatedBy: user.id });
    const document = (await authorizedExit({ tenantId: tenant.id }, processId)).document_id;
    assert.deepEqual(await post(to.yard.id, to.spot.id, { document_id: document, same_person_reason: "Somente uma pessoa no plantão" }), [201, undefined]);
    const again = (await api("GET", "/yard-transfers")).body.data[0];
    const arrivalPath = `/${processId}/yard-transfers/${again.id}/receive`;
    const arrival = { ...confirmed, client_action_id: randomUUID(), divergence_note: "Retrovisor quebrado" };
    const [arrived, simultaneousReplay] = await Promise.all([
      api("POST", arrivalPath, arrival),
      api("POST", arrivalPath, arrival),
    ]);
    assert.equal(simultaneousReplay.status, 200, JSON.stringify(simultaneousReplay.body));
    assert.deepEqual(simultaneousReplay.body, arrived.body);
    assert.deepEqual((await api("POST", arrivalPath, arrival)).body, arrived.body);
    assert.deepEqual((await api("POST", arrivalPath, { ...arrival, client_action_id: randomUUID() })).why, [409, "yard_transfer_closed"]);
    const receivedEvents = await repo.listEvents(tenant.id, processId);
    assert.equal(receivedEvents.filter((event) => event.type === "YARD_TRANSFER" &&
      (event.payload as { phase?: string }).phase === "received").length, 1);
    assert.deepEqual([arrived.status, arrived.body.data.status, arrived.body.data.divergenceNote], [200, "RECEIVED", "Retrovisor quebrado"]);
    assert.equal("debtOpenAmount" in arrived.body.data, false, "sem ver valores, a chegada não mostra a dívida");
    const settled = await repo.findProcessById(tenant.id, processId);
    assert.deepEqual([settled?.yardId, settled?.status, settled?.enteredAt?.getTime()], [to.yard.id, "ACTIVE_CUSTODY", enteredAt.getTime()]);
    assert.equal((await yards.findSpotById(tenant.id, to.spot.id))?.currentProcessId, processId);
    assert.deepEqual(movedCalls, [[tenant.id, serviceOrderId, to.yard.id]]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetPriceTableRuntimeForTests();
    resetTariffRuntimeForTests();
    resetYardRuntimeForTests();
  }
});

// Controle complementar da posição da guarda: não substitui T-TP-07 HTTP/DB.
test("guarda física: trajeto impede saída, mas não bloqueio e desbloqueio judicial", async () => {
  const { assertPhysicalExitAllowedTx } = await import("../src/modules/impound/impound-renajud.js");
  const { YardTransferReader } = await import("../src/modules/impound/impound-yard-transfer.js");
  const tenantId = randomUUID();
  const processId = randomUUID();
  const yardId = randomUUID();
  let transferReads = 0;
  let renajudReads = 0;
  const tx = {
    yardTransfer: { findFirst: async ({ where }: { where: { tenant_id: string; process_id: string; status: string } }) => {
      transferReads += 1;
      assert.deepEqual(where, { tenant_id: tenantId, process_id: processId, status: "IN_TRANSIT" });
      return { id: randomUUID() };
    } },
    $queryRaw: async () => { renajudReads += 1; return [{ blocked: false }]; },
  };
  for (const to of [{ status: "RELEASED" as const }, { status: "TRANSFERRED_OUT" as const }, { yardId: randomUUID() }]) {
    await assert.rejects(
      () => assertPhysicalExitAllowedTx(tx as never, { tenantId, processId, from: { status: "ACTIVE_CUSTODY", yardId }, to }, new YardTransferReader(tx as never)),
      (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit",
    );
  }
  assert.equal(transferReads, 3);
  assert.equal(renajudReads, 0);
  for (const [from, to] of [["ACTIVE_CUSTODY", "JUDICIAL_HOLD"], ["JUDICIAL_HOLD", "ACTIVE_CUSTODY"]] as const) {
    await assert.doesNotReject(() => assertPhysicalExitAllowedTx(tx as never, { tenantId, processId, from: { status: from, yardId }, to: { status: to } }, new YardTransferReader(tx as never)));
  }
  assert.equal(transferReads, 3, "bloqueio e desbloqueio não consultam a guarda de saída física");
});

// Controle unitário complementar: os repositórios consultam a troca depois de travar o processo.
test("trajeto bloqueia abertura da liberação e elegibilidade sob a trava do processo", async () => {
  const [{ PrismaReleaseRepository }, { PrismaAuctionRepository }] = await Promise.all([
    import("../src/modules/release/release-prisma.repository.js"),
    import("../src/modules/auction/auction-prisma.repository.js"),
  ]);
  for (const kind of ["release", "auction"] as const) {
    const tenantId = randomUUID();
    const processId = randomUUID();
    let locked = false;
    let reads = 0;
    const tx = {
      $queryRaw: async (sql: TemplateStringsArray, ...parameters: unknown[]) => {
        assert.match(sql.join("?"), /FOR UPDATE/);
        assert.deepEqual(parameters, [tenantId, processId]);
        assert.equal(locked, false, "nenhuma outra consulta precede a guarda da troca");
        locked = true;
        return [{ status: "ACTIVE_CUSTODY", yard_id: randomUUID(), entered_at: new Date(), frozen_at: null,
          custody_seq_head: 0, custody_hash_head: null }];
      },
      yardTransfer: { findFirst: async ({ where }: { where: { tenant_id: string; process_id: string; status: string } }) => {
        assert.equal(locked, true);
        assert.deepEqual(where, { tenant_id: tenantId, process_id: processId, status: "IN_TRANSIT" });
        reads += 1;
        return { id: randomUUID() };
      } },
    };
    const input = { tenantId, processId, expectedFrom: "ACTIVE_CUSTODY", occurredAt: new Date() };
    const attempt = kind === "release"
      ? () => new PrismaReleaseRepository(tx as never).startReleaseAtomic(input as never)
      : () => new PrismaAuctionRepository(tx as never).markEligibleAtomic(input as never);
    await assert.rejects(attempt, (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit", kind);
    assert.equal(reads, 1, kind);
  }
});

// Controle complementar da inclusão em lote; não substitui a prova DB da corrida.
test("trajeto bloqueia inclusão simples e em massa em lote depois da trava", async () => {
  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  for (const kind of ["simple", "batch"] as const) {
    const tenantId = randomUUID();
    const processId = randomUUID();
    const eventId = randomUUID();
    const actorId = randomUUID();
    let lockedProcess = false;
    let reads = 0;
    const tx = {
      $executeRaw: async () => 1,
      $queryRaw: async (sql: TemplateStringsArray) => {
        const query = sql.join("?");
        assert.match(query, /FOR UPDATE/);
        if (query.includes("auction_events")) return [{ status: "DRAFT", auction_on: new Date() }];
        assert.match(query, /impound_processes/);
        lockedProcess = true;
        return [{ id: processId }];
      },
      yardTransfer: { findFirst: async ({ where }: { where: { tenant_id: string; process_id: string; status: string } }) => {
        assert.equal(lockedProcess, true);
        assert.deepEqual(where, { tenant_id: tenantId, process_id: processId, status: "IN_TRANSIT" });
        reads += 1;
        return { id: randomUUID() };
      } },
    };
    const client = { $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx) };
    const repo = new RlsPrismaAuctionEventRepository(client as never);
    const attempt = kind === "simple"
      ? () => repo.addLot(tenantId, eventId, processId, actorId, null, null)
      : () => repo.addLots(tenantId, eventId, [processId], actorId, new Map());
    await assert.rejects(attempt, (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit", kind);
    assert.equal(reads, 1, kind);
  }
});

// Controles complementares com história semeada; não substituem as jornadas HTTP ou DB.
test("memória conserva a primeira entrada, retém documentos e bloqueia vagas em trajeto", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetYardRuntimeForTests();
  const { getMemoryBranchRepositoryForTests, resetBranchRuntimeForTests } = await import("../src/modules/branches/branch.service.js");
  resetBranchRuntimeForTests();
  const { getMemoryAuctionEventRepositoryForTests, resetAuctionEventRuntimeForTests } = await import("../src/modules/auction/auction.service.js");
  resetAuctionEventRuntimeForTests();
  try {
    const tenantId = randomUUID();
    const processId = randomUUID();
    const actorId = randomUUID();
    const yards = getMemoryYardRepositoryForTests();
    const branches = getMemoryBranchRepositoryForTests();
    const makeYard = async (name: string, timezone: string) => {
      const branchId = randomUUID();
      const yard = await yards.createYard({ tenantId, branchId, name, address: "Rua", timezone });
      branches.registerYardForTests(tenantId, yard.id, branchId);
      return { yard, branchId };
    };
    const origin = await makeYard("Entrada", "Pacific/Kiritimati");
    const middle = await makeYard("Intermediário", "America/Sao_Paulo");
    const current = await makeYard("Atual", "America/Adak");
    const impound = getMemoryImpoundRepositoryForTests();
    const now = new Date("2026-01-04T12:00:00Z");
    impound.seedProcessForTests({ id: processId, tenantId, yardId: current.yard.id, vehicleUnidentified: false,
      profileId: randomUUID(), status: "ACTIVE_CUSTODY", originAuthority: "Órgão", enteredAt: new Date("2026-01-01T12:00:00Z"),
      custodySeqHead: 0, createdAt: now, updatedAt: now });
    const firstDocument = randomUUID();
    const openDocument = randomUUID();
    const foreignDocument = randomUUID();
    impound.seedYardTransferForTests({ id: randomUUID(), tenantId, processId, fromYardId: middle.yard.id, toYardId: current.yard.id,
      status: "CANCELLED", authorizationDocumentId: randomUUID(), createdAt: new Date("2025-12-30T13:00:00Z"), closedAt: new Date("2025-12-30T14:00:00Z") });
    impound.seedYardTransferForTests({ id: randomUUID(), tenantId: randomUUID(), processId, fromYardId: current.yard.id, toYardId: middle.yard.id,
      status: "RECEIVED", authorizationDocumentId: foreignDocument, createdAt: new Date("2025-12-31T13:00:00Z"), closedAt: new Date("2025-12-31T14:00:00Z") });
    impound.seedYardTransferForTests({ id: randomUUID(), tenantId, processId, fromYardId: origin.yard.id, toYardId: middle.yard.id,
      status: "RECEIVED", authorizationDocumentId: firstDocument, createdAt: new Date("2026-01-01T13:00:00Z"), closedAt: new Date("2026-01-01T14:00:00Z") });
    impound.seedYardTransferForTests({ id: randomUUID(), tenantId, processId, fromYardId: middle.yard.id, toYardId: current.yard.id,
      status: "RECEIVED", authorizationDocumentId: randomUUID(), createdAt: new Date("2026-01-02T13:00:00Z"), closedAt: new Date("2026-01-02T14:00:00Z") });
    impound.seedYardTransferForTests({ id: randomUUID(), tenantId, processId, fromYardId: current.yard.id, toYardId: middle.yard.id,
      status: "IN_TRANSIT", authorizationDocumentId: openDocument, createdAt: new Date("2026-01-03T13:00:00Z") });
    const context = await getMemoryChargeRepositoryForTests().loadAccrualContext(tenantId, processId);
    assert.equal(context?.branchId, current.branchId);
    assert.equal(context?.entryBranchId, origin.branchId);
    assert.equal(context?.timezone, "Pacific/Kiritimati");
    assert.ok(impound.exitDocumentsInUse(tenantId).has(firstDocument));
    assert.ok(impound.exitDocumentsInUse(tenantId).has(openDocument));
    assert.equal(impound.exitDocumentsInUse(tenantId).has(foreignDocument), false);
    assert.doesNotThrow(() => impound.assertNoOpenYardTransfer(randomUUID(), processId));
    assert.throws(() => impound.assertNoOpenYardTransfer(tenantId, processId),
      (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit");
    const [{ getMemoryReleaseRepositoryForTests }, { getMemoryAuctionRepositoryForTests }] = await Promise.all([
      import("../src/modules/release/release.service.js"), import("../src/modules/auction/auction.service.js"),
    ]);
    const operation = { tenantId, processId, actorId, expectedFrom: "ACTIVE_CUSTODY", occurredAt: now };
    await assert.rejects(() => getMemoryReleaseRepositoryForTests().startReleaseAtomic(operation as never),
      (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit");
    await assert.rejects(() => getMemoryAuctionRepositoryForTests().markEligibleAtomic(operation as never),
      (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit");
    assert.equal((await impound.findProcessById(tenantId, processId))?.status, "ACTIVE_CUSTODY");
    const events = getMemoryAuctionEventRepositoryForTests();
    const { event } = await events.create(tenantId, actorId, randomUUID(), { branchId: null, name: "Evento",
      auctionOn: new Date("2026-02-01T00:00:00Z"), edictOn: null, classification: "SCRAP", legacyClassificationLabel: null });
    await assert.rejects(() => events.addLot(tenantId, event.id, processId, actorId, null, null),
      (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit");
    await assert.rejects(() => events.addLots(tenantId, event.id, [processId], actorId, new Map()),
      (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit");
    assert.equal((await events.listLots(tenantId, event.id, 0, 50)).total, 0);
    const area = await yards.createArea({ tenantId, yardId: current.yard.id, kind: "BLOCK", name: "Q" });
    const occupied = await yards.createSpot({ tenantId, areaId: area.id, code: "1" });
    const free = await yards.createSpot({ tenantId, areaId: area.id, code: "2" });
    await yards.allocate({ tenantId, spotId: occupied.id, processId, actorId });
    for (const attempt of [
      () => impound.assignSpotAtomic({ tenantId, processId, spotId: free.id, actorId, occurredAt: now }),
      () => impound.vacateSpotAtomic({ tenantId, processId, spotId: occupied.id, actorId, occurredAt: now }),
      () => impound.moveSpotAtomic({ tenantId, processId, fromSpotId: occupied.id, toSpotId: free.id, actorId, occurredAt: now }),
    ]) {
      await assert.rejects(attempt, (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit");
      assert.equal((await yards.findSpotById(tenantId, occupied.id))?.currentProcessId, processId);
      assert.equal((await yards.findSpotById(tenantId, free.id))?.status, "FREE");
    }
    const transition = (expectedFrom: "ACTIVE_CUSTODY" | "JUDICIAL_HOLD", to: "ACTIVE_CUSTODY" | "JUDICIAL_HOLD" | "RELEASED") =>
      impound.applyTransition({ tenantId, processId, expectedFrom, to, setEnteredAt: false, setFrozenAt: false,
        event: { type: "STATUS_CHANGE", payload: { from: expectedFrom, to }, occurredAt: now, actorId } });
    await assert.rejects(() => transition("ACTIVE_CUSTODY", "RELEASED"),
      (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit");
    assert.equal((await transition("ACTIVE_CUSTODY", "JUDICIAL_HOLD")).status, "JUDICIAL_HOLD");
    assert.equal((await transition("JUDICIAL_HOLD", "ACTIVE_CUSTODY")).status, "ACTIVE_CUSTODY");
    const hold = await impound.holdProcessAtomic({ tenantId, processId, actorId, yardId: current.yard.id,
      foundation: "Ordem judicial", occurredAt: now });
    assert.equal(hold.process.status, "JUDICIAL_HOLD");
    const unheld = await impound.releaseHoldAtomic({ tenantId, processId, actorId, yardId: current.yard.id,
      reason: "Decisão posterior", documentReference: "OFICIO-1", occurredAt: now });
    assert.equal(unheld.process.status, "ACTIVE_CUSTODY");
    assert.equal((await yards.findSpotById(tenantId, occupied.id))?.currentProcessId, processId);
  } finally {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetYardRuntimeForTests();
    resetBranchRuntimeForTests();
    resetAuctionEventRuntimeForTests();
  }
});

// Exercício direto complementar do início em memória; a rota ainda precisa do contrato de resposta definido.
test("início em memória reserva destino sem fechar ou duplicar a passagem", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetYardRuntimeForTests();
  const { resetAuctionEventRuntimeForTests } = await import("../src/modules/auction/auction.service.js");
  resetAuctionEventRuntimeForTests();
  try {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const processId = randomUUID();
    const now = new Date();
    const enteredAt = new Date(now.getTime() - 60_000);
    const yards = getMemoryYardRepositoryForTests();
    const fromYard = await yards.createYard({ tenantId, branchId: randomUUID(), name: "Origem", address: "Rua", timezone: "America/Sao_Paulo" });
    const toYard = await yards.createYard({ tenantId, branchId: randomUUID(), name: "Destino", address: "Rua", timezone: "America/Sao_Paulo" });
    const fromArea = await yards.createArea({ tenantId, yardId: fromYard.id, kind: "BLOCK", name: "A" });
    const toArea = await yards.createArea({ tenantId, yardId: toYard.id, kind: "BLOCK", name: "B" });
    const fromSpot = await yards.createSpot({ tenantId, areaId: fromArea.id, code: "1" });
    const toSpot = await yards.createSpot({ tenantId, areaId: toArea.id, code: "1" });
    const impound = getMemoryImpoundRepositoryForTests();
    impound.seedProcessForTests({ id: processId, tenantId, yardId: fromYard.id, vehicleUnidentified: false, profileId: randomUUID(),
      status: "ACTIVE_CUSTODY", originAuthority: "Órgão", enteredAt, custodySeqHead: 0, createdAt: now, updatedAt: now });
    await yards.allocate({ tenantId, spotId: fromSpot.id, processId, actorId });
    const { parseExitAuthorization } = await import("../src/modules/impound/impound-exit-authorization.js");
    const authorization = parseExitAuthorization(await authorizedExit({ tenantId }, processId), "SAME_TENANT_YARD");
    const input = { tenantId, processId, actorId, destinationType: "SAME_TENANT_YARD" as const,
      destinationYardId: toYard.id, destinationSpotId: toSpot.id, exitAt: now, recordedAt: now,
      reason: "Mudança interna", authorization };
    const transfer = await impound.startYardTransfer(input);
    assert.deepEqual([transfer.status, transfer.fromYardId, transfer.toYardId, transfer.fromSpotId, transfer.toSpotId],
      ["IN_TRANSIT", fromYard.id, toYard.id, fromSpot.id, toSpot.id]);
    assert.equal((await yards.findSpotById(tenantId, fromSpot.id))?.status, "FREE");
    assert.equal((await yards.findSpotById(tenantId, toSpot.id))?.currentProcessId, processId);
    const process = await impound.findProcessById(tenantId, processId);
    assert.equal(process?.status, "ACTIVE_CUSTODY");
    assert.equal(process?.yardId, fromYard.id);
    assert.equal(process?.enteredAt?.getTime(), enteredAt.getTime());
    assert.ok(impound.exitDocumentsInUse(tenantId).has(authorization.documentId));
    const events = await impound.listEvents(tenantId, processId);
    assert.equal(events.filter((event) => event.type === "YARD_TRANSFER" && (event.payload as { phase?: string }).phase === "started").length, 1);
    await assert.rejects(() => impound.startYardTransfer(input),
      (error: unknown) => (error as { reason?: string }).reason === "yard_transfer_in_transit");
    assert.equal((await yards.findSpotById(tenantId, toSpot.id))?.currentProcessId, processId);
  } finally {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetYardRuntimeForTests();
    resetAuctionEventRuntimeForTests();
  }
});
