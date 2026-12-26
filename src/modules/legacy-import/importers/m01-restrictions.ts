type RestrictionType = "RENAJUD" | "FINANCING" | "THEFT" | "BLOCK" | "JUDICIAL_CASE";
type Plan = { restrictions: { type: RestrictionType; legacyBlockCode?: string }[]; notices: string[] };
const NO_BLOCK_CODES = new Set(["", "0", "1"]);
const JUDICIAL = new Set(["4", "5", "6", "8", "9", "10", "11", "12", "13", "14"]);
const BLOCK = new Set(["2", "3", "7"]);
export function planM01Restrictions(rows: readonly Readonly<Record<string, unknown>>[], vehicles: readonly Readonly<Record<string, unknown>>[] = []): Map<string, Plan> {
  const plans = new Map<string, Plan>();
  // Restrições já incluídas por veículo: a mesma dupla (tipo, código) entra uma vez só.
  const included = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = String(row.vea_id_veic ?? "").trim();
    if (!key) continue;
    const plan = plans.get(key) ?? { restrictions: [], notices: [] };
    plans.set(key, plan);
    const seen = included.get(key) ?? new Set<string>();
    included.set(key, seen);
    const add = (type: RestrictionType, legacyBlockCode?: string) => {
      const pair = `${type}:${legacyBlockCode ?? ""}`;
      if (seen.has(pair)) return;
      seen.add(pair);
      plan.restrictions.push({ type, ...(legacyBlockCode ? { legacyBlockCode } : {}) });
    };
    if (row.vea_tem_renajud === "S") add("RENAJUD");
    if (row.vea_financiado === "S") add("FINANCING");
    if (row.vea_roubo === "S") add("THEFT");
    const code = String(row.vea_bloqueio ?? "").trim();
    if (NO_BLOCK_CODES.has(code)) continue;
    if (JUDICIAL.has(code)) add("JUDICIAL_CASE", code);
    else if (BLOCK.has(code)) add("BLOCK", code);
    else plan.notices.push(`codigo_bloqueio_desconhecido:${code}`);
  }
  for (const vehicle of vehicles) {
    const key = String(vehicle.sourceKey ?? "").trim();
    const status = String(vehicle.ve_status ?? "").trim();
    if (!key || (status !== "15" && status !== "16")) continue;
    const plan = plans.get(key) ?? { restrictions: [], notices: [] };
    plans.set(key, plan);
    if (status === "15" && plan.restrictions.length === 0) plan.restrictions.push({ type: "BLOCK" });
    if (status === "16" && !plan.restrictions.some((item) => item.type === "THEFT")) plan.restrictions.push({ type: "THEFT" });
  }
  return plans;
}
