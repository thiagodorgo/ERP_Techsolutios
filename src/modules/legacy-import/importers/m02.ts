// B-LEG-M02-15a — planejador das vistorias históricas.
// Lê linhas das 6 tabelas de vistoria do sistema antigo e produz um plano de projeção:
// ChecklistRun + ChecklistRunAnswer + LegacyInspectionMap, ou área de espera com motivo explícito.
// Nenhuma linha é descartada; coluna vazia permanece como item ausente (paridade mínima).

export type LegacyInspectionSourceRow = {
  readonly vi_id: string | number;
  readonly vi_es?: string | null;
  readonly vi_data?: string | null;
  readonly vi_km?: string | number | null;
  readonly vev_id_veiculo?: string | number | null;
  readonly vi_empresa?: string | number | null;
  readonly [item: string]: unknown;
};

export type PlannedM02Inspection = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly epoch: string;
  readonly vehicleKind: "CAR" | "MOTORCYCLE" | "TRUCK" | "TRAILER" | "UNKNOWN";
  readonly direction: "E" | "S" | null;
  readonly km: number | null;
  readonly businessDate: Date | null;
  readonly items: readonly PlannedM02Item[];
  readonly oldCompanyCode: string | null;
  readonly vehicleSourceKey: string | null;
};

export type PlannedM02Item = {
  readonly componentLabel: string;
  readonly value: "S" | "N" | "A";
};

export type HeldM02Inspection = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly reason:
    | "empty_direction"
    | "invalid_epoch"
    | "ambiguous_vehicle"
    | "orphan_vehicle"
    | "invalid_km";
};

export type LegacyM02InspectionsPlan = {
  readonly planned: readonly PlannedM02Inspection[];
  readonly held: readonly HeldM02Inspection[];
};

const ITEM_PREFIXES = ["vi_item", "vi_lanterna", "vi_farol", "vi_parachoque", "vi_retrovisor",
  "vi_porta", "vi_vidro", "vi_parabrisa", "vi_pneu", "vi_roda", "vi_calota",
  "vi_banco", "vi_painel", "vi_volante", "vi_teto", "vi_capô", "vi_portamalas",
  "vi_estepe", "vi_macaco", "vi_chave", "vi_triangulo", "vi_extintor",
  "vi_placa", "vi_documento", "vi_bateria", "vi_motor", "vi_freio",
  "vi_suspensao", "vi_escapamento", "vi_oleo"] as const;

const DIRECTION_VALUES = ["E", "S"] as const;

type EpochBucket = "pre_2020" | "y2020" | "y2021" | "y2022" | "y2023" | "y2024" | "y2025" | "undetermined";

const TABLE_VEHICLE_KIND: Record<string, "CAR" | "MOTORCYCLE" | "TRUCK" | "TRAILER" | "UNKNOWN"> = {
  vistoria1: "CAR",
  vistoriacarro: "CAR",
  vistoriamoto: "MOTORCYCLE",
  vistoriaveiculo: "UNKNOWN",
  vistoriacaminhao: "TRUCK",
  vistoriacarreta: "TRAILER",
};

function epochBucket(dateStr: string | null | undefined): { bucket: EpochBucket; date: Date | null } {
  if (!dateStr) return { bucket: "undetermined", date: null };

  const trimmed = String(dateStr).trim();
  // Formatos comuns do legado: DD/MM/YYYY, YYYY-MM-DD, YYYYMMDD
  let parsed: Date | null = null;

  // DD/MM/YYYY
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (dmy) {
    const d = new Date(`${dmy[3]!}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}T00:00:00Z`);
    if (!isNaN(d.getTime())) parsed = d;
  }

  // YYYY-MM-DD
  if (!parsed) {
    const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (ymd) {
      const d = new Date(`${ymd[1]!}-${ymd[2]!}-${ymd[3]!}T00:00:00Z`);
      if (!isNaN(d.getTime())) parsed = d;
    }
  }

  // YYYYMMDD
  if (!parsed) {
    const ymd2 = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
    if (ymd2) {
      const d = new Date(`${ymd2[1]!}-${ymd2[2]!}-${ymd2[3]!}T00:00:00Z`);
      if (!isNaN(d.getTime())) parsed = d;
    }
  }

  if (!parsed) return { bucket: "undetermined", date: null };

  const year = parsed.getUTCFullYear();
  if (year < 2020) return { bucket: "pre_2020", date: parsed };
  if (year === 2020) return { bucket: "y2020", date: parsed };
  if (year === 2021) return { bucket: "y2021", date: parsed };
  if (year === 2022) return { bucket: "y2022", date: parsed };
  if (year === 2023) return { bucket: "y2023", date: parsed };
  if (year === 2024) return { bucket: "y2024", date: parsed };
  if (year === 2025) return { bucket: "y2025", date: parsed };
  return { bucket: "undetermined", date: parsed };
}

function parseKm(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

function extractItems(row: LegacyInspectionSourceRow): PlannedM02Item[] {
  const items: PlannedM02Item[] = [];
  for (const key of Object.keys(row)) {
    const prefix = ITEM_PREFIXES.find((p) => key.startsWith(p));
    if (!prefix) continue;
    const raw = row[key];
    const val = typeof raw === "string" ? raw.trim().toUpperCase() : "";
    if (val === "S" || val === "N" || val === "A") {
      items.push({ componentLabel: key, value: val });
    }
  }
  return items;
}

const KNOWN_TABLES = new Set([
  "vistoria1",
  "vistoriacarro",
  "vistoriamoto",
  "vistoriaveiculo",
  "vistoriacaminhao",
  "vistoriacarreta",
]);

export function planLegacyM02Inspections(
  sourceTable: string,
  rows: readonly LegacyInspectionSourceRow[],
): LegacyM02InspectionsPlan {
  if (!KNOWN_TABLES.has(sourceTable)) {
    throw new Error(`legacy_m02_unknown_table:${sourceTable}`);
  }

  const planned: PlannedM02Inspection[] = [];
  const held: HeldM02Inspection[] = [];

  for (const row of rows) {
    const sourceKey = String(row.vi_id ?? "").trim();
    if (!sourceKey) {
      throw new Error("legacy_m02_source_key_missing");
    }

    const directionRaw = (row.vi_es ?? "").toString().trim().toUpperCase();
    const direction = DIRECTION_VALUES.includes(directionRaw as typeof DIRECTION_VALUES[number])
      ? (directionRaw as "E" | "S")
      : null;

    // Direção vazia → espera (A3: sentido faltante produz pendência explícita sem run inventada)
    if (!direction) {
      held.push({ sourceTable, sourceKey, reason: "empty_direction" });
      continue;
    }

    const { bucket: epoch, date: businessDate } = epochBucket(row.vi_data);

    // Época inválida → espera
    if (epoch === "undetermined" && businessDate === null) {
      held.push({ sourceTable, sourceKey, reason: "invalid_epoch" });
      continue;
    }

    const km = parseKm(row.vi_km);

    // Km inválido → espera (A3)
    if (row.vi_km !== null && row.vi_km !== undefined && String(row.vi_km).trim() !== "" && km === null) {
      held.push({ sourceTable, sourceKey, reason: "invalid_km" });
      continue;
    }

    const vehicleKind = TABLE_VEHICLE_KIND[sourceTable] ?? "UNKNOWN";
    const oldCompanyCode = row.vi_empresa != null ? String(row.vi_empresa).trim() || null : null;
    const vehicleSourceKey = row.vev_id_veiculo != null ? String(row.vev_id_veiculo).trim() || null : null;

    const items = extractItems(row);

    planned.push({
      sourceTable,
      sourceKey,
      epoch,
      vehicleKind,
      direction,
      km,
      businessDate,
      items,
      oldCompanyCode,
      vehicleSourceKey,
    });
  }

  return { planned, held };
}
