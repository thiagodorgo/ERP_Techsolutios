import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryAuctionRepository } from "../src/modules/auction/auction.repository.js";
import { InMemoryChargeRepository } from "../src/modules/charging/charge.repository.js";
import { InMemoryNotificationRepository } from "../src/modules/impound/impound.notifications.repository.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { InMemoryReleaseRepository } from "../src/modules/release/release.repository.js";

const tenantId = "20000000-0000-4000-8000-000000000001";
const profileId = "30000000-0000-4000-8000-000000000001";
const processId = "40000000-0000-4000-8000-000000000001";
const now = new Date("2026-01-01T00:00:00Z");
const process: ImpoundProcess = {
  id: processId,
  tenantId,
  vehicleUnidentified: true,
  profileId,
  status: "ACTIVE_CUSTODY",
  enteredAt: now,
  originAuthority: "Órgão",
  custodySeqHead: 0,
  createdAt: now,
  updatedAt: now,
};
const impound = {
  findProcessById: async (wantedTenant: string, wantedProcess: string) =>
    wantedTenant === tenantId && wantedProcess === processId ? process : undefined,
  appendEvent: async () => ({ process, event: {} }),
  listDailySuspensions: async () => [],
};

test("B-O6R-12 C11: memória congela cobrança na primeira leitura e preserva catch-up do ponteiro nulo", async () => {
  const charge = new InMemoryChargeRepository(impound as never);
  charge.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    dailyServiceCatalogId: "50000000-0000-4000-8000-000000000001",
  });
  const chargeBefore = await charge.loadAccrualContext(tenantId, processId);
  charge.setProfileForTests(tenantId, profileId, { scope: "PRIVATE_CONTRACT", model: "CALENDAR", cap: "UNLIMITED" });
  assert.deepEqual(await charge.loadAccrualContext(tenantId, processId), chargeBefore);
});

test("B-O6R-12 C11: cobrança em memória usa o retrato da abertura e só busca o ponteiro ausente", async () => {
  const liveService = "50000000-0000-4000-8000-000000000001";
  const frozenService = "50000000-0000-4000-8000-000000000002";
  const frozenRegime: NonNullable<ImpoundProcess["regime"]> = {
    scope: "PUBLIC_AGREEMENT",
    ownerNotifDays: 5,
    noticeEdictDay: 10,
    auctionEligibleDay: 60,
    auctionEdictBusinessDays: 10,
    dailyModel: "ROLLING_24H",
    dailyCap: "SIX_MONTHS",
    releaseRequirements: [],
    dailyDateMidnightRule: true,
    dailyDateOvernightRule: true,
    dailyFreeAllowance: "1.5",
    dailyQuantityCap: "8",
  };
  for (const dailyServiceCatalogId of [frozenService, undefined]) {
    const charge = new InMemoryChargeRepository({
      ...impound,
      findProcessById: async () => ({ ...process, regime: { ...frozenRegime, dailyServiceCatalogId } }),
    } as never);
    charge.setProfileForTests(tenantId, profileId, {
      scope: "PRIVATE_CONTRACT",
      model: "CALENDAR",
      cap: "UNLIMITED",
      dailyServiceCatalogId: liveService,
      dailyFreeAllowance: 99,
      dailyItemCap: 100,
    });
    const context = await charge.loadAccrualContext(tenantId, processId);
    assert.equal(context?.scope, "PUBLIC_AGREEMENT");
    assert.equal(context?.model, "ROLLING_24H");
    assert.equal(context?.cap, "SIX_MONTHS");
    assert.equal(context?.dailyServiceCatalogId, dailyServiceCatalogId ?? liveService);
    assert.equal(context?.dailyDateMidnightRule, true);
    assert.equal(context?.dailyDateOvernightRule, true);
    assert.equal(context?.dailyFreeAllowance, 1.5);
    assert.equal(context?.dailyItemCap, 8);
  }
});

test("B-O6R-12 C21a: memória congela notificações na primeira leitura", async () => {
  const notifications = new InMemoryNotificationRepository(impound as never);
  notifications.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 5, noticeEdictDay: 10 });
  const notificationBefore = await notifications.loadScheduleContext(tenantId, processId);
  notifications.setProfileForTests(tenantId, profileId, { scope: "PRIVATE_CONTRACT", ownerNotifDays: 99, noticeEdictDay: 100 });
  assert.deepEqual(await notifications.loadScheduleContext(tenantId, processId), notificationBefore);
});

test("B-O6R-12 C21b: memória congela leilão na primeira leitura", async () => {
  const auction = new InMemoryAuctionRepository(impound as never, async () => false);
  auction.setAuctionProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    ownerNotifDays: 5,
    noticeEdictDay: 10,
    auctionEligibleDay: 60,
  });
  const auctionBefore = await auction.getAuctionProfile(tenantId, processId);
  auction.setAuctionProfileForTests(tenantId, profileId, {
    scope: "PRIVATE_CONTRACT",
    ownerNotifDays: 50,
    noticeEdictDay: 100,
    auctionEligibleDay: 90,
  });
  assert.deepEqual(await auction.getAuctionProfile(tenantId, processId), auctionBefore);
});

test("B-O6R-12 C21c: memória congela liberação na primeira leitura", async () => {
  const release = new InMemoryReleaseRepository(impound as never, {} as never);
  release.setProfileRequirementsForTests(tenantId, profileId, [{ code: "a", label: "A", required: true }]);
  const releaseBefore = await release.loadReleaseRequirements(tenantId, processId);
  release.setProfileRequirementsForTests(tenantId, profileId, [{ code: "b", label: "B", required: false }]);
  assert.deepEqual(await release.loadReleaseRequirements(tenantId, processId), releaseBefore);
});
