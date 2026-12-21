import type { ReleaseLegacyBilledPeriodPort } from "../../src/modules/release/release-legacy-billed-period.js";

export const notApplicableLegacyBilledPeriod: ReleaseLegacyBilledPeriodPort = async () => ({
  applies: false,
  status: "not_applicable",
  checkedAt: null,
  legacyBilledThrough: null,
});
