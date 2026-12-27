import assert from "node:assert/strict";
import test from "node:test";

import { parseGroupManagerBody } from "../src/modules/subscription-billing/economic-groups/economic-group-managers.service.js";

test("T-7B · o comando explícito de retomada se distingue de nomeação e sucessão", () => {
  assert.deepEqual(parseGroupManagerBody({ resumePendingAccess: true }), { resumePendingAccess: true });
  assert.equal(parseGroupManagerBody({}), undefined);
  for (const body of [{ resumePendingAccess: false }, { resumePendingAccess: true, reason: "Troca" }]) {
    assert.throws(() => parseGroupManagerBody(body), { reason: "invalid_group_manager_body", statusCode: 422 });
  }
});

test("T-7B · origem legada é recusada antes de consultar conta ou credencial", async () => {
  const { resolveManagerOrigin } = await import("../src/modules/subscription-billing/economic-groups/economic-group-manager-origin.js");
  type Input = Parameters<typeof resolveManagerOrigin>[1];
  type Tx = Parameters<typeof resolveManagerOrigin>[0];
  let reads = 0;
  const noRead = async () => { reads += 1; return null; };
  const tx = {
    tenant: { findUnique: noRead }, economicGroupMember: { findFirst: noRead },
    $executeRaw: noRead, $queryRaw: noRead,
  } as unknown as Tx;
  await assert.rejects(resolveManagerOrigin(tx, { origin_tenant_id: null, origin_user_id: null } as Input), {
    reason: "group_manager_origin_invalid",
  });
  assert.equal(reads, 0);
});

test("T-7B · resolvedor recusa retorno ambíguo antes de consultar credencial", async () => {
  const { resolveManagerOrigin } = await import("../src/modules/subscription-billing/economic-groups/economic-group-manager-origin.js");
  type Input = Parameters<typeof resolveManagerOrigin>[1];
  type Tx = Parameters<typeof resolveManagerOrigin>[0];
  const tenantId = "90b944dc-1f77-48e4-8a77-26010aad5d1c";
  const userId = "d9a332f0-2a58-46d7-b729-60ce447e459a";
  const identityId = "9a3bb0fd-a1ec-434b-85e0-f4d7f31be13e";
  const groupId = "e5599ef7-c489-4206-8443-d90ea24be196";
  const day = new Date("2026-12-27");
  const account = {
    user_id: userId, identity_id: identityId, name: "Conta", status: "active", created_at: day,
    tenant_admin: true, organization_wide: true,
  };
  let accountReads = 0;
  const tx = {
    tenant: { findUnique: async () => ({ id: tenantId, name: "Org", status: "active" }) },
    economicGroupMember: { findFirst: async () => ({ group_id: groupId, valid_from: day }) },
    $executeRaw: async () => 1,
    $queryRaw: async () => {
      accountReads += 1;
      return [account, account];
    },
  } as unknown as Tx;
  const mark = {
    origin_tenant_id: tenantId, origin_user_id: userId, identity_id: identityId, group_id: groupId, today: "2026-12-27",
  } as Input;
  await assert.rejects(resolveManagerOrigin(tx, mark), { reason: "group_manager_origin_ambiguous" });
  assert.equal(accountReads, 1);
});
