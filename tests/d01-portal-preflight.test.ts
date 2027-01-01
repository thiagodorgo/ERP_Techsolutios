import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { AuthorityAccessLinkRedeemService } from "../src/modules/authority/authority-access-link-redeem.service.js";
import { InMemoryAuthorityAccessLinkRepository } from "../src/modules/authority/authority-access-link.repository.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { hashOpaqueValue } from "../src/modules/auth/services/account-security.crypto.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryPortalAccessLogRepository } from "../src/modules/portal-shared/index.js";

test("D01-LINK-1 cheap preflight precedes password work; consumption still rechecks state", async () => {
  const tenantId = randomUUID();
  const credentials = new InMemoryAuthorityCredentialRepository();
  const links = new InMemoryAuthorityAccessLinkRepository(credentials);
  const credential = await credentials.create({ tenantId, authorityName: "Fixture", username: "fixture", passwordHash: "old", createdBy: null, accessStatus: "LINK_SENT" });
  const issued = await links.issue({ tenantId, credentialId: credential.id, tokenHash: hashOpaqueValue("fixture-token"), expiresAt: new Date(Date.now() + 60_000), createdBy: randomUUID() });
  assert.ok(issued);
  let calls = 0;
  const service = new AuthorityAccessLinkRedeemService({
    tenantId, links, accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS), logSecret: "test-fixture",
    hashPassword: async () => { calls++; await links.revoke(tenantId, issued.linkId); return "new"; },
  });
  const input = { token: "fixture-token", password: "fixture-password", ip: "192.0.2.1" };
  assert.equal(await links.isLive(tenantId, hashOpaqueValue(input.token)), true);
  assert.deepEqual(await service.redeem(input), { kind: "invalid_link" });
  assert.equal(calls, 1);
  assert.equal((await credentials.findById(tenantId, credential.id))?.passwordHash, "old");
  assert.deepEqual(await service.redeem(input), { kind: "invalid_link" });
  assert.equal(calls, 1);
});
