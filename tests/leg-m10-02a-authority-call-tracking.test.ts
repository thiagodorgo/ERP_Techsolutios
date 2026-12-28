import { strict as assert } from "node:assert";
import { test } from "node:test";
import { authorityCallEta } from "../src/modules/authority/authority-removal-eta.js";

test("ETA usa aceite, duração e relógio, com piso zero e estados finais", () => {
  const accepted = new Date("2026-12-28T12:00:00Z");
  assert.deepEqual(authorityCallEta("on_route", accepted, 30, new Date("2026-12-28T12:10:00Z")), { estimatedArrivalAt: "2026-12-28T12:30:00.000Z", etaMinutes: 20 });
  assert.equal(authorityCallEta("on_route", accepted, 30, new Date("2026-12-28T13:00:00Z")).etaMinutes, 0);
  assert.equal(authorityCallEta("arrived", accepted, 30, accepted).etaMinutes, 0);
  assert.deepEqual(authorityCallEta("accepted", accepted, null, accepted), { estimatedArrivalAt: null, etaMinutes: null });
});


