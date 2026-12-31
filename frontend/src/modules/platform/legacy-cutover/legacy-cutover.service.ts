import { isMockMode } from "../../../config/env";
import { ApiError, apiData } from "../../../services/api/client";
import type { LegacyCutoverData, RollbackCurrent } from "./legacy-cutover.types";
import { emptyLegacyCutover } from "./legacy-cutover.types";

// B-LEG-M14-11 (T5) — leitura do console da volta. Toda leitura passa `{ method: "GET" }`
// literal (chamada sem o literal conta como escrita). 403 vira "acesso não permitido";
// o resto vira erro de tela, sem número parcial.

export async function getLegacyCutoverCurrent(): Promise<LegacyCutoverData> {
  if (isMockMode()) return emptyLegacyCutover("mock");
  try {
    const current = await apiData<RollbackCurrent | null>("/legacy-import/rollback/current", { method: "GET" });
    return { source: "api", current, forbidden: false, stale: false, failure: null };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return { ...emptyLegacyCutover("fallback"), forbidden: true };
    return { ...emptyLegacyCutover("fallback"), failure: "unavailable" };
  }
}