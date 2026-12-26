import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { OperatorProfileService } from "../src/modules/operator-profiles/operator-profile.service.js";
import { InMemoryOperatorProfileRepository } from "../src/modules/operator-profiles/operator-profile.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
const a = randomUUID(), b = randomUUID(), both = randomUUID();
const empty = resolveUserAccessScope([]);
const yard = (id: string) => ({ ...empty, yardIds: new Set([id]) });

async function fixture() {
  const repo = new InMemoryOperatorProfileRepository();
  const admin = new OperatorProfileService(repo);
  const service = new OperatorProfileService(repo, {
    reachUsers: async () => ({
      actorScope: yard("A"),
      scopeOf: id => id === a ? yard("A") : id === b ? yard("B") :
        id === both ? { ...empty, yardIds: new Set(["A","B"]) } : empty,
    }),
  });
  const local = await admin.create(actor, { user_id: a });
  const remote = await admin.create(actor, { user_id: b });
  return { service, admin, local, remote };
}

test("T-USR-32 detalhe e lista antes da paginação", async () => {
  const { service, admin, local, remote } = await fixture();
  const missing = await service.get(actor, randomUUID()).catch(error => error);
  assert.equal(missing.statusCode, 404);
  await assert.rejects(service.get(actor, remote.id), missing);
  assert.equal((await service.list(actor, { limit: 1 })).total, 1);
  assert.deepEqual((await service.list(actor, {})).items, [local]);
  assert.equal((await admin.list(actor, {})).total, 2);
});

test("T-USR-32 gestão exige alcance integral", async () => {
  const { service, admin, local, remote } = await fixture();
  const shared = await admin.create(actor, { user_id: both });
  for (const user_id of [b, randomUUID()]) {
    await assert.rejects(service.create(actor, { user_id }), { statusCode: 404 });
  }
  await assert.rejects(service.update(actor, remote.id, {}), { statusCode: 404 });
  const denied = { statusCode: 403, reason: "target_not_manageable" };
  await assert.rejects(service.create(actor, { user_id: both }), denied);
  await assert.rejects(service.update(actor, shared.id, {}), denied);
  await assert.rejects(service.create(actor, { user_id: actor.userId }), denied);
  await service.update(actor, local.id, { notes: "local" });
});

test("titular sem alcance aceita e revoga apenas o consentimento", async () => {
  const { service, admin } = await fixture();
  const own = await admin.create(actor, { user_id: actor.userId });
  await service.applyOwnTrackingConsentGrant(actor, own.id, new Date(own.updatedAt.getTime() + 1));
  assert.equal((await service.get(actor, own.id)).trackingConsent, true);
  await assert.rejects(service.update(actor, own.id, { notes: "extra" }), { statusCode: 403 });
  assert.equal((await service.update(actor, own.id, { tracking_consent: false })).trackingConsent, false);
});
