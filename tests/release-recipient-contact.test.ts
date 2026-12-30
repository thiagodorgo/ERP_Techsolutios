import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach, mock } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { createMemoryPartyService, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { createMemoryProcessPartyService, getMemoryProcessPartyRoleRepositoryForTests, resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { contatoEmail } from "./helpers/pessoa-completa.js";

// B-LEG-M01-06a — contato de quem retira e data informada (T-09, T-10), no serviço real em memória. A mesma recusa pela
// rota HTTP está em tests/release-carrier.test.ts (T-03) e sob a trava do banco em tests/release-carrier-db.test.ts (T-18).

type Json = Record<string, unknown>;

afterEach(() => mock.timers.reset());

function relogio(iso: string): void {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: new Date(iso) });
}

const ator = (tenantId: string): ReleaseActorContext => ({
  tenantId,
  userId: randomUUID(),
  roles: ["manager"],
  permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle", "parties:manage", "parties:read", "parties:read_personal"],
});

function recusa(status: number, reason: string, code = "RELEASE_INVALID") {
  return (error: unknown) => {
    const e = error as { statusCode?: number; code?: string; reason?: string };
    assert.deepEqual([e.statusCode, e.code, e.reason], [status, code, reason]);
    return true;
  };
}

/** Processo em custódia ativa, num pátio com o fuso pedido, com a remoção lançada. */
async function emCustodia(timezone = "America/Sao_Paulo") {
  resetYardRuntimeForTests();
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPartyRuntimeForTests();
  resetProcessPartyRuntimeForTests();
  const tenantId = randomUUID();
  const who = ator(tenantId);
  const impound = getMemoryImpoundRepositoryForTests();
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId, name: "Pátio", address: "Rua A, 1", timezone });
  const profileId = randomUUID();
  const evento = (from: string | null, to: string) => ({ type: "STATUS_CHANGE" as const, payload: { from, to, reason: null }, occurredAt: new Date(Date.now() - 60_000) });
  const process = await impound.createProcess({
    tenantId, profileId, yardId: yard.id, vehicleUnidentified: false, vehiclePlate: "AAA0001", vehicleModel: "Modelo sintético", vehicleColor: "Prata", vehicleChassis: "CH-0001",
    ownerName: "Dono Teste", originAuthority: "Autoridade de teste", openingEvent: evento(null, "IN_REMOVAL"),
  });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: evento("IN_REMOVAL", "RECEPTION") });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: evento("RECEPTION", "ACTIVE_CUSTODY") });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PRIVATE", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: undefined as never });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
  return { tenantId, who, processId: process.id, service: createMemoryReleaseService() };
}

async function quitarEAprovar(ctx: Awaited<ReturnType<typeof emCustodia>>): Promise<void> {
  const { tenantId, who, processId, service } = ctx;
  const conta = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: `Caixa ${randomUUID()}`, kind: "cash", currency: "BRL", openingBalance: 0, status: "active" });
  await setProcessYardAccount(tenantId, processId, conta.id);
  await createMemoryChargeService().settle(who, processId, { account_id: conta.id, payment_method: "cash", amount: "150.00", client_action_id: randomUUID() });
  await service.approve(who, processId, { authority_reference: "OFICIO-1", ...(await attachReleaseDocument(who, processId)) });
}

test("recipient phone and informed release date validate the answered option A", async () => {
  relogio("2026-12-28T15:00:00.000Z");
  const { who, processId, service } = await emCustodia();
  await service.start(who, processId, recipientForStart);
  const gravar = (body: Json) => service.setRecipient(who, processId, body);

  for (const phone of ["1234567", "123456789012", "11 9876A-4321", "11#98765#4321", "+55 1234567", 11987654321]) {
    await assert.rejects(gravar({ recipient_phone: phone }), recusa(422, "recipient_phone_invalid"), String(phone));
  }
  for (const phone of ["98765432", "(11) 98765-4321", "11987654321", "+55 (11) 98765-4321", "(55) 99876-5432"]) {
    assert.equal((await gravar({ recipient_phone: phone })).recipientPhone, phone);
  }

  await assert.rejects(gravar({ release_date_informed: "2026-12-29" }), recusa(422, "release_date_informed_future"));
  for (const invalida of ["28/12/2026", "2026-02-30", "2026-12-28T00:00:00Z", 20261228]) {
    await assert.rejects(gravar({ release_date_informed: invalida }), recusa(422, "release_date_informed_invalid"), String(invalida));
  }
  for (const data of ["2026-12-28", "2026-12-01"]) {
    const gravada = await gravar({ release_date_informed: data });
    assert.equal(gravada.releaseDateInformed?.toISOString(), `${data}T00:00:00.000Z`);
    assert.equal(gravada.releasedAt, undefined, "a data informada não substitui o instante do servidor");
  }

  // "Hoje" é o dia no fuso do pátio: 23:30 de 28/12 em Manaus já é 29/12 em São Paulo.
  relogio("2026-12-29T03:30:00.000Z");
  const manaus = await emCustodia("America/Manaus");
  await manaus.service.start(manaus.who, manaus.processId, recipientForStart);
  await assert.rejects(manaus.service.setRecipient(manaus.who, manaus.processId, { release_date_informed: "2026-12-29" }), recusa(422, "release_date_informed_future"));
  assert.ok((await manaus.service.setRecipient(manaus.who, manaus.processId, { release_date_informed: "2026-12-28" })).releaseDateInformed);
});

test("consume requires recipient phone and street and snapshots current Party contacts", async () => {
  relogio("2026-12-28T15:00:00.000Z");
  for (const [body, passa] of [
    [{}, false],
    [{ recipient_street: "Rua Um" }, false],
    [{ recipient_phone: "11987654321" }, false],
    [{ recipient_phone: "11987654321", recipient_street: "Rua Um" }, true],
  ] as Array<[Json, boolean]>) {
    const ctx = await emCustodia();
    await ctx.service.start(ctx.who, ctx.processId, recipientForStart);
    // Retrato anterior à virada: o registro persistido ainda não tinha contatos.
    const repo = getMemoryReleaseRepositoryForTests() as unknown as { releases: Array<{ recipientPhone?: string; recipientStreet?: string }> };
    const legacy = repo.releases[repo.releases.length - 1];
    legacy.recipientPhone = undefined;
    legacy.recipientStreet = undefined;
    await ctx.service.setRecipient(ctx.who, ctx.processId, body);
    await quitarEAprovar(ctx);
    if (passa) {
      assert.equal((await ctx.service.consume(ctx.who, ctx.processId)).release.status, "COMPLETED");
    } else {
      await assert.rejects(ctx.service.consume(ctx.who, ctx.processId), recusa(409, "recipient_contact_missing", "IMPOUND_GUARD_FAILED"), JSON.stringify(body));
      assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(ctx.tenantId, ctx.processId))?.status, "RELEASE_IN_PROGRESS");
    }
  }

  // Pessoa do cadastro: o retrato sai dos contatos correntes; o corpo explícito vence campo a campo.
  const ctx = await emCustodia();
  const pessoas = createMemoryProcessPartyService();
  const registrar = (role: string, nome: string, documento: string, contacts: Json[]) =>
    pessoas.register(ctx.who as never, ctx.processId, { role, display_name: nome, document_type: "CPF", document: documento, contacts });
  const dono = await registrar("OWNER", "Dono Sintético", "52998224725", [
    { kind: "PHONE", source: "cadastro", phone: "(81) 3333-4444" },
    { kind: "ADDRESS", source: "cadastro", street: "Rua do Cadastro", number: "10", neighborhood: "Centro", city: "Recife", state: "PE", postal_code: "50000000", ibge_code: "2611606" },
  ]);
  const semTelefone = await registrar("DRIVER", "Condutor Sintético", "11144477735", [contatoEmail()]);
  await ctx.service.start(ctx.who, ctx.processId, recipientForStart);
  const retrato = await ctx.service.setRecipient(ctx.who, ctx.processId, { recipient_party_id: dono.party.id });
  assert.deepEqual([retrato.recipientPhone, retrato.recipientStreet, retrato.recipientNumber, retrato.recipientNeighborhood, retrato.recipientCity, retrato.recipientState, retrato.recipientPostalCode],
    ["(81) 3333-4444", "Rua do Cadastro", "10", "Centro", "Recife", "PE", "50000000"]);
  const explicito = await ctx.service.setRecipient(ctx.who, ctx.processId, { recipient_party_id: dono.party.id, recipient_phone: "11987654321" });
  assert.deepEqual([explicito.recipientPhone, explicito.recipientStreet], ["11987654321", "Rua do Cadastro"]);

  // Trocar a pessoa não carrega o contato da anterior: sem telefone no cadastro novo, o gate volta a cobrar.
  await assert.rejects(ctx.service.setRecipient(ctx.who, ctx.processId, { recipient_party_id: semTelefone.party.id }), recusa(422, "release_recipient_incomplete"));
  const intacta = await ctx.service.get(ctx.who, ctx.processId);
  assert.deepEqual([intacta.release.recipientPhone, intacta.release.recipientStreet], ["11987654321", "Rua do Cadastro"]);

  // Corpo inválido não deixa rastro: o terceiro de fora do processo não é registrado quando o telefone é recusado.
  const terceiro = await createMemoryPartyService().create(ctx.who as never, { kind: "PERSON", display_name: "Terceiro Sintético", document_type: "CPF", document: "39053344705", documents: [], contacts: [contatoEmail()], kinds: [] });
  await assert.rejects(
    ctx.service.setRecipient(ctx.who, ctx.processId, { recipient_party_id: terceiro.id, recipient_authorization: "AUT-1", recipient_phone: "123" }),
    recusa(422, "recipient_phone_invalid"),
  );
  assert.deepEqual(await getMemoryProcessPartyRoleRepositoryForTests().findActiveByParty(ctx.tenantId, ctx.processId, terceiro.id), []);
});

test("for-repair dossier accepts the same contact and transport fields", async () => {
  relogio("2026-12-28T15:00:00.000Z");
  const { who, processId, service } = await emCustodia();
  const prazo = "2027-01-15T12:00:00.000Z";
  await assert.rejects(service.startForRepair(who, processId, { repair_deadline: prazo, transport_mode: "THIRD_PARTY" }), recusa(422, "carrier_plate_missing"));
  assert.equal(await getMemoryReleaseRepositoryForTests().getActiveReleaseView(who.tenantId, processId), undefined, "a recusa não monta dossiê");
  const { view } = await service.startForRepair(who, processId, {
    repair_deadline: prazo, recipient_name: "Quem Transporta", recipient_phone: "11987654321", recipient_street: "Rua Um",
    transport_mode: "THIRD_PARTY", carrier_plate: "abc-1d23", release_date_informed: "2026-12-28",
  });
  assert.deepEqual([view.release.recipientPhone, view.release.recipientStreet, view.release.transportMode, view.release.carrierPlate, view.release.releaseDateInformed?.toISOString().slice(0, 10)],
    ["11987654321", "Rua Um", "THIRD_PARTY", "ABC1D23", "2026-12-28"]);
});
