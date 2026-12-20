import assert from "node:assert/strict";
import test from "node:test";

import { toPortalDashboardDto, toPortalQueuePageDto } from "../src/modules/authority/authority-portal.dto.js";

test("T-1912-02 DTOs permitidos do portal da autoridade não contêm notificações", () => {
  const allowedDtos = [
    toPortalDashboardDto([]),
    toPortalQueuePageDto({ items: [], total: 0, limit: 20, offset: 0 }),
  ];
  assert.equal(JSON.stringify(allowedDtos).includes("notifications"), false);
});
