import assert from "node:assert/strict";
import test from "node:test";
import * as service from "../frontend/src/modules/audit/audit-events.service";

 test("dia civil inclui evento das 22:30 no último dia", () => {
  const query = new URLSearchParams(service.buildQuery({ from: "2026-12-27", to: "2026-12-28" }));
  const event = Date.parse("2026-12-28T22:30:00-03:00");
  assert.ok(Date.parse(query.get("from")!) <= event);
  assert.ok(Date.parse(query.get("to")!) >= event);
  assert.equal(query.get("from"), "2026-12-27T00:00:00.000-03:00");
});

test("450 eventos em páginas limitadas, sem linhas repetidas", () => {
  let result = { events: [], source: "api", forbidden: false } as import("../frontend/src/modules/audit/audit-events.types").AuditEventsData;
  const ids = Array.from({ length: 450 }, (_, i) => String(i));
  for (let offset = 0; offset < ids.length; offset += 50) {
    const query = new URLSearchParams(service.buildQuery({ limit: 50, offset }));
    assert.equal(Number(query.get("limit")), 50);
    assert.equal(Number(query.get("offset") ?? 0), offset);
    const events = ids.slice(Math.max(0, offset - (offset ? 1 : 0)), offset + 50).map((id) => ({ id, when: "", whenIso: "", actor: "", action: "" }));
    result = service.appendAuditPage(result, { events, source: "api", forbidden: false, nextOffset: offset + 50 < 450 ? offset + 50 : undefined });
  }
  assert.equal(result.events.length, 450);
  assert.equal(new Set(result.events.map((event) => event.id)).size, 450);
  assert.equal(result.nextOffset, undefined);
});
