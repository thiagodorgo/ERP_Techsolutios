import assert from "node:assert/strict";
import test from "node:test";

import { assertLegacyImportIssuePayoutGate } from "../src/modules/legacy-import/legacy-import-issues.repository.js";

test("EM-1130 T-22 (a) M05_E07 sem payouts:reconcile recusa antes do perfil", async () => {
  let profileChecked = 0;
  await assert.rejects(
    assertLegacyImportIssuePayoutGate("M05_E07", false, async () => {
      profileChecked += 1;
      return true;
    }),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "payouts_reconcile_required",
  );
  assert.equal(profileChecked, 0);
});

test("EM-1130 T-22 (b) M05_E07 com a chave e sem perfil recusa", async () => {
  await assert.rejects(
    assertLegacyImportIssuePayoutGate("M05_E07", true, async () => false),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "payout_profile_missing",
  );
});

test("EM-1130 T-22 (c) código não financeiro passa sem chamar o perfil", async () => {
  let profileChecked = 0;
  await assert.doesNotReject(
    assertLegacyImportIssuePayoutGate("DATE_IMPOSSIBLE", false, async () => {
      profileChecked += 1;
      throw new Error("não deveria olhar o perfil");
    }),
  );
  assert.equal(profileChecked, 0);
  await assert.doesNotReject(
    assertLegacyImportIssuePayoutGate("M05_E07", true, async () => true),
  );
});
