import assert from "node:assert/strict";
import test from "node:test";

import { buildQuery } from "../src/modules/patios/processes/processes.service";
import { buildProcessListFilters } from "../src/modules/patios/processes/processes.list";

test("T-14: a lacuna de proprietário filtra o universo do servidor, inclusive total e página", () => {
  const filters = buildProcessListFilters({
    queue: "all", status: "all", yardId: "", vehicleTypeId: "", search: "", authority: "",
    periodStart: "", periodEnd: "", missingRequiredEntryPhotos: false, sort: null,
    page: 2, pageSize: 20, personGap: "missing_owner",
  });
  const query = buildQuery(filters);
  assert.match(query, /person_gap=missing_owner/);
  assert.match(query, /offset=20/);
});
