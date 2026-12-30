import { seedMemoryConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { createMemoryAuctionService, getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { toAuctionPickupProjectionDto, toAuthorizePickupDto, toRecordPickupDto } from "../src/modules/auction/auction.dto.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import { getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import { resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

// B-LEG-M06-05a — allowlist §2.8 das respostas da retirada. As chaves de cada resposta são EXATAS (campo novo = teste
// vermelho) e nenhum valor sensível do ato aparece: nome, documento, placa inteira, transportador, referência
// documental, observação, relação, organização ou motivo judicial. A trilha persistida é conferida no -db (T-A13b).

const SENSITIVE = ["Pessoa Teste", "00000000191", "00000000272", "ABC1D23", "Transportadora Teste", "PROC-2026/77", "Observação interna", "0009999-11.2026"];

test("T-A13 — payload e auditoria da retirada obedecem allowlist", async () => {
  resetImpoundRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetPartyRuntimeForTests();
  resetProcessPartyRuntimeForTests();
  resetYardRuntimeForTests();
  getMemoryUserAccessScopeStoreForTests().reset();
  const tenantId = randomUUID();
  const now = new Date();
  const processId = randomUUID();
  const process: ImpoundProcess = {
    id: processId, tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "AUCTION_CLOSED", frozenAt: new Date(now.getTime() - 86_400_000),
    originAuthority: "Autoridade Municipal", enteredAt: new Date(now.getTime() - 90 * 86_400_000), custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
  getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  getMemoryAuctionRepositoryForTests().seedAttemptForTests({ id: randomUUID(), tenantId, processId, roundNumber: 1, outcome: "SOLD", winnerRef: "Arrematante 01", soldAmount: "9500.00", recordedBy: randomUUID(), createdAt: now, updatedAt: now });
  await getMemoryImpoundRepositoryForTests().createLegalRestriction({ tenantId, processId, type: "JUDICIAL_CASE", reason: "Ação 0009999-11.2026", origin: "MANUAL", validFrom: new Date(now.getTime() - 3_600_000), caseNumber: "0009999-11.2026.8.26.0001" });
  const parties = getMemoryPartyRepositoryForTests();
  const winner = await parties.create({ tenantId, kind: "PERSON", displayName: "Pessoa Teste Arrematante", documentType: "CPF", documentKey: "00000000191", identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: [] });
  const third = await parties.create({ tenantId, kind: "PERSON", displayName: "Pessoa Teste Procurador", documentType: "CPF", documentKey: "00000000272", identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: [] });
  const actor: AuctionActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "auction:pickup"] as AuctionActorContext["permissions"] };
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const service = createMemoryAuctionService();

  await seedMemoryConfirmedWinner(tenantId, processId, winner.id);
  const authorization = await service.authorizePickup(actor, processId, {
    winner_party_id: winner.id, collector_party_id: third.id, collector_relationship: "Procurador", authorization_document_reference: "PROC-2026/77",
    transport: { modality: "CARRIER", plate: "ABC1D23", carrier_name: "Transportadora Teste", file_base64: "QUJD", path: "/tmp/x" }, observation: "Observação interna",
  });
  const authorizationDto = toAuthorizePickupDto(authorization);
  assert.deepEqual(Object.keys(authorizationDto.data).sort(), ["authorizationId", "authorizedAt", "created", "restrictionAlerts", "soldRound"]);
  assert.deepEqual(authorizationDto.data.restrictionAlerts.map((alert) => Object.keys(alert).sort()), [["label", "type"]], "alerta só com tipo e rótulo");
  assert.deepEqual(Object.keys(authorization.authorization.transport).sort(), ["carrierName", "modality", "plate"], "transporte gravado sem arquivo nem caminho");

  const pickup = await service.recordPickup(actor, processId);
  const pickupDto = toRecordPickupDto(pickup);
  assert.deepEqual(Object.keys(pickupDto.data).sort(), ["authorizationId", "created", "exitId", "pickedUpAt", "pickupId", "status"]);

  const projection = toAuctionPickupProjectionDto(await getMemoryAuctionRepositoryForTests().getPickupState(tenantId, processId));
  assert.deepEqual(Object.keys(projection.pickupAuthorization ?? {}).sort(), [
    "authorizedAt", "collectorIsWinner", "collectorRelationship", "hasAuthorizationDocument", "id", "restrictionAlerts", "soldRound", "supersedesId", "termTemplateVersion", "transport", "version",
  ]);
  assert.deepEqual(Object.keys(projection.pickup ?? {}).sort(), ["authorizationId", "exitId", "id", "pickedUpAt", "termTemplateVersion"]);

  for (const [name, payload] of [["autorização", authorizationDto], ["retirada", pickupDto], ["projeção", projection]] as const) {
    const text = JSON.stringify(payload);
    for (const value of [...SENSITIVE, tenantId, winner.id, third.id]) {
      assert.equal(text.includes(value), false, `${name} não expõe ${value}`);
    }
  }
});
