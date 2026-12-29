import assert from "node:assert/strict";
import test from "node:test";

import { PORTAL_ACTIONS } from "../src/modules/portal-shared/portal-access-log.types.js";

test("T-R1-D04: o catálogo de auditoria preserva as 19 ações e acrescenta, em ordem, as cinco do portal do dono e as ações de chamados da autoridade", () => {
  assert.deepEqual(PORTAL_ACTIONS, [
    "CHALLENGE_ISSUED",
    "LOOKUP",
    "DOSSIER_VIEWED",
    "RELEASE_REQUESTED",
    "LOGIN",
    "REMOVAL_REQUESTED",
    "RELEASE_DECIDED",
    "PHOTO_VIEWED",
    "CUSTODY_DOCUMENT_UPLOADED",
    "CUSTODY_DOCUMENT_LISTED",
    "CUSTODY_DOCUMENT_DOWNLOADED",
    "REPAIR_PHOTO_LISTED",
    "REPAIR_PHOTO_UPLOADED",
    "REPAIR_PHOTO_DOWNLOADED",
    "QUEUE_LISTED",
    "DASHBOARD_VIEWED",
    "LOCATION_NOTICE_ACCEPTED",
    "ACCESS_LINK_REDEEMED",
    "EXTERNAL_STATUS_QUERIED",
    "PAYMENT_PROJECTED",
    "PAYMENT_INTENT_REQUESTED",
    "PAYMENT_REQUERY_REQUESTED",
    "PAYMENT_CONFIRMED_VIEWED",
    "PAYER_RECORDED",
    "REMOVAL_ARRIVAL_CONFIRMED",
    "REMOVAL_CALLS_LISTED",
  ]);
});
