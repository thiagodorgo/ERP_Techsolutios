// B-LEG-M09-01 — fundação de dados de remoção e prestadores: planner puro do importador repetível.
// Fontes: PLANO/M09.md §3 (oito famílias de COL), DIC/dicionario.csv (semântica medida), emenda
// EM-M09-decisoes-do-dono (P-M09-01..06 na recomendação) e EM-GLOBAL-empresa-e-filial (*_empresa = filial).
// Nada aqui abre banco, rede ou provedor: o executor (m09.import.ts) aplica o plano contra um alvo
// injetado; o repositório Prisma grava sob RLS com idempotência por origem+id legado (LegacyRecordMap).
// O original íntegro de cada linha das 6 tabelas inteiras do M09 vai ao acervo (HistoricalRecord);
// referência órfã, placa inválida, data impossível e estado ambíguo vão à área de espera, nunca ao lixo.

import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";
import type { WorkOrderStatus } from "../../work-orders/work-order.types.js";
import { isLegacyRowDeleted } from "../contracts/legacy-deletion-marks.js";
import { resolveLegacyWallClock } from "../legacy-wall-clock.js";

// ── Plano de colunas do M09 (92 colunas, 6 tabelas inteiras) ─────────────────────────────────────
// veiculos (5 colunas) e veiculos_autorizados (1 coluna) são compartilhadas com M01/M08: o M09 só
// projeta o valor no alvo vivo; o registro completo é preservado pelo módulo dono.

export const LEGACY_M09_TABLES = [
  "atendimento",
  "atendimento_seguradora",
  "autoridades",
  "departamentos",
  "motoristas",
  "reboques",
] as const;
export type LegacyM09Table = (typeof LEGACY_M09_TABLES)[number];

export const LEGACY_M09_KEY_COLUMNS: Record<LegacyM09Table, string> = {
  atendimento: "at_id",
  atendimento_seguradora: "at_id",
  autoridades: "au_id",
  departamentos: "dt_id",
  motoristas: "mt_id",
  reboques: "rb_id",
};

/** Compila o inventário M09 versionado (docs/migracao-legado/inventario-esquema-m09.csv). */
export function compileLegacyM09ColumnPlan(rows: readonly LegacyColumnInventoryRow[]): readonly LegacyColumnPlan[] {
  if (rows.length !== 92) throw new Error(`legacy_m09_column_count:${rows.length}`);
  const ids = new Set<string>();
  const plan = rows.map((row) => {
    if (ids.has(row.itemId)) throw new Error(`legacy_m09_column_duplicate:${row.itemId}`);
    ids.add(row.itemId);
    const separator = row.itemId.indexOf(".");
    if (separator <= 0 || separator === row.itemId.length - 1) throw new Error(`legacy_m09_column_invalid:${row.itemId}`);
    const table = row.itemId.slice(0, separator);
    if (!(LEGACY_M09_TABLES as readonly string[]).includes(table)) throw new Error(`legacy_m09_table_unknown:${table}`);
    return Object.freeze({
      ...row,
      table,
      column: row.itemId.slice(separator + 1),
      destination: m09DestinationFor(row),
    });
  });
  const tables = new Set(plan.map((item) => item.table));
  if (tables.size !== LEGACY_M09_TABLES.length) throw new Error(`legacy_m09_table_count:${tables.size}`);
  if (plan.filter((item) => item.destination === "structure_only").length !== 16) {
    throw new Error("legacy_m09_structure_only_count");
  }
  if (plan.filter((item) => item.destination === "record_map").length !== 36) {
    throw new Error("legacy_m09_record_map_count");
  }
  return Object.freeze(plan);
}

function m09DestinationFor(row: LegacyColumnInventoryRow): LegacyColumnPlan["destination"] {
  if (row.usage === "sempre_vazia") return "structure_only";
  if (row.description === "correspondencia → LegacyRecordMap") return "record_map";
  // trabalho → alvo vivo e historico → HistoricalRecord preservam o original no payload do acervo;
  // a projeção no alvo vivo é feita pelo executor, coluna a coluna, sem apagar o original.
  return "historical_record";
}

// ── Normalização operacional (o original permanece no acervo e no mapa) ─────────────────────────

/** Placa brasileira antiga (ABC1234) ou Mercosul (ABC1D23), normalizada em maiúsculas sem separadores. */
export function normalizeLegacyPlate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const compact = String(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(compact)) return null;
  return compact;
}

/** Os 8 tipos fechados de reboque medidos no sistema velho (cabecalho.php:266-275, via dicionário). */
export const PROVIDER_VEHICLE_KIND_BY_LEGACY_LABEL = {
  "Plataforma Hidráulica": "PLATAFORMA_HIDRAULICA",
  "Rampa": "RAMPA",
  "Lança": "LANCA",
  "Asa Delta": "ASA_DELTA",
  "Munk": "MUNK",
  "Lança p/ Caminhão": "LANCA_CAMINHAO",
  "Plataforma p/ Caminhão": "PLATAFORMA_CAMINHAO",
  "Carro/Motos SOS": "CARRO_MOTOS_SOS",
} as const;
export type ProviderVehicleKind = (typeof PROVIDER_VEHICLE_KIND_BY_LEGACY_LABEL)[keyof typeof PROVIDER_VEHICLE_KIND_BY_LEGACY_LABEL];

export function providerVehicleKindFromLegacy(value: unknown): ProviderVehicleKind | null {
  if (typeof value !== "string") return null;
  const label = value.trim() as keyof typeof PROVIDER_VEHICLE_KIND_BY_LEGACY_LABEL;
  return PROVIDER_VEHICLE_KIND_BY_LEGACY_LABEL[label] ?? null;
}

export const AUTHORITY_UNIT_KINDS = ["ORGAO", "DELEGACIA", "UOP", "SETOR"] as const;
export type AuthorityUnitKind = (typeof AUTHORITY_UNIT_KINDS)[number];

// ── Data+hora legadas → instante (só quando ambas válidas; fuso de negócio America/Sao_Paulo) ─────

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** Converte data (YYYY-MM-DD) e hora (HH:MM[:SS]) do relógio de São Paulo em instante UTC. */
export function legacyCallInstant(dateValue: unknown, timeValue: unknown): Date | null {
  const dateText = typeof dateValue === "string" ? dateValue.trim() : "";
  const timeText = typeof timeValue === "string" ? timeValue.trim() : "";
  if (!dateText && !timeText) return null;
  const date = DATE.exec(dateText);
  const time = TIME.exec(timeText);
  if (!date || !time) return null;
  const year = Number(date[1]);
  const month = Number(date[2]);
  const day = Number(date[3]);
  const hour = Number(time[1]);
  const minute = Number(time[2]);
  const second = time[3] === undefined ? 0 : Number(time[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
    return null;
  }
  const resolved = resolveLegacyWallClock(year, month, day, hour, minute, second, "America/Sao_Paulo");
  if (!resolved.exists) return null;
  return new Date(resolved.instantMs);
}

/** Data de negócio (YYYY-MM-DD) → instante UTC meia-noite; impossível devolve null (original no acervo). */
export function legacyBusinessDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = DATE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
    return null;
  }
  return calendar;
}

// ── Estado do chamado: conversão explícita, nunca por texto livre ───────────────────────────────

export type LegacyCallFlags = {
  readonly aberto: unknown;
  readonly emAtendimento: unknown;
  readonly chegou: unknown;
};

/**
 * Tabela fechada (dicionário medido): at_chegou C/F = encerrado no pátio → completed; P = a caminho do
 * pátio → in_progress; S = chegou ao local → on_site; at_em_atendimento S = aceito → on_route;
 * at_aberto N = encerrado → completed; aberto S sem aceite → open. Valor fora do domínio → null (espera).
 */
export function convertLegacyCallStatus(flags: LegacyCallFlags): WorkOrderStatus | null {
  const aberto = flag(flags.aberto, ["S", "N"]);
  const emAtendimento = flag(flags.emAtendimento, ["S", "N"]);
  const chegou = flag(flags.chegou, ["N", "S", "C", "P", "F"]);
  if (aberto === null || emAtendimento === null || chegou === null) return null;
  if (chegou === "C" || chegou === "F") return "completed";
  if (chegou === "P") return "in_progress";
  if (chegou === "S") return "on_site";
  if (emAtendimento === "S") return "on_route";
  if (aberto === "N") return "completed";
  return "open";
}

function flag(value: unknown, domain: readonly string[]): string | null {
  if (value === null || value === undefined || String(value).trim() === "") return "N";
  const normalized = String(value).trim().toUpperCase();
  return domain.includes(normalized) ? normalized : null;
}

// ── Linhas legadas (tipos abertos: o transformador valida o manifesto de colunas) ────────────────

export type LegacyM09Row = Readonly<Record<string, unknown>>;

export type HeldM09Row = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly reason: string;
};

// ── Unidades da autoridade (setores → delegacias → UOP; órgão é provisionado no bloco 02) ───────

export type PlannedAuthorityUnit = {
  readonly sourceTable: "setores" | "delegacias" | "uop";
  readonly sourceKey: string;
  readonly kind: AuthorityUnitKind;
  readonly name: string;
  readonly parentSourceTable: "setores" | "delegacias" | null;
  readonly parentSourceKey: string | null;
  readonly yardSourceKey: string | null;
  readonly isActive: boolean;
};

export type LegacyAuthorityUnitsPlan = {
  readonly units: readonly PlannedAuthorityUnit[];
  readonly held: readonly HeldM09Row[];
};

export function planLegacyAuthorityUnits(input: {
  readonly sectorRows: readonly LegacyM09Row[];
  readonly delegaciaRows: readonly LegacyM09Row[];
  readonly uopRows: readonly LegacyM09Row[];
}): LegacyAuthorityUnitsPlan {
  const units: PlannedAuthorityUnit[] = [];
  const held: HeldM09Row[] = [];

  for (const row of input.sectorRows) {
    const sourceKey = requiredKey(row.st_id, "legacy_sector_source_key_missing");
    const name = text(row.st_descricao);
    if (!name) {
      held.push({ sourceTable: "setores", sourceKey, reason: "missing_name" });
      continue;
    }
    units.push({
      sourceTable: "setores",
      sourceKey,
      kind: "SETOR",
      name,
      parentSourceTable: null,
      parentSourceKey: null,
      yardSourceKey: null,
      isActive: !isDeleted(row.st_apagado),
    });
  }

  for (const row of input.delegaciaRows) {
    const sourceKey = requiredKey(row.de_id, "legacy_delegacia_source_key_missing");
    const name = text(row.de_nome);
    const sector = key(row.de_setor);
    if (!name) {
      held.push({ sourceTable: "delegacias", sourceKey, reason: "missing_name" });
      continue;
    }
    if (!sector || sector === "0") {
      held.push({ sourceTable: "delegacias", sourceKey, reason: "missing_parent" });
      continue;
    }
    units.push({
      sourceTable: "delegacias",
      sourceKey,
      kind: "DELEGACIA",
      name,
      parentSourceTable: "setores",
      parentSourceKey: sector,
      yardSourceKey: null,
      isActive: !isDeleted(row.de_apagado),
    });
  }

  for (const row of input.uopRows) {
    const sourceKey = requiredKey(row.uop_id, "legacy_uop_source_key_missing");
    const name = text(row.uop_nome);
    const delegacia = key(row.uop_delegacia);
    if (!name) {
      held.push({ sourceTable: "uop", sourceKey, reason: "missing_name" });
      continue;
    }
    if (!delegacia || delegacia === "0") {
      held.push({ sourceTable: "uop", sourceKey, reason: "missing_parent" });
      continue;
    }
    units.push({
      sourceTable: "uop",
      sourceKey,
      kind: "UOP",
      name,
      parentSourceTable: "delegacias",
      parentSourceKey: delegacia,
      yardSourceKey: nonZeroKey(row.uop_patio),
      isActive: !isDeleted(row.uop_apagado),
    });
  }

  return { units, held };
}

// ── Reboques/equipamentos → ProviderVehicle ─────────────────────────────────────────────────────

export type PlannedProviderVehicle = {
  readonly sourceKey: string;
  readonly plate: string;
  readonly plateOriginal: string;
  readonly kind: ProviderVehicleKind;
  readonly supplierSourceKey: string;
  readonly isActive: boolean;
  readonly branchCode: string | null;
};

export type LegacyProviderVehiclesPlan = {
  readonly vehicles: readonly PlannedProviderVehicle[];
  readonly held: readonly HeldM09Row[];
};

export function planLegacyProviderVehicles(rows: readonly LegacyM09Row[]): LegacyProviderVehiclesPlan {
  const vehicles: PlannedProviderVehicle[] = [];
  const held: HeldM09Row[] = [];
  for (const row of rows) {
    const sourceKey = requiredKey(row.rb_id, "legacy_reboque_source_key_missing");
    const plateOriginal = text(row.rb_placa) ?? "";
    const plate = normalizeLegacyPlate(row.rb_placa);
    if (!plate) {
      held.push({ sourceTable: "reboques", sourceKey, reason: "invalid_plate" });
      continue;
    }
    const kind = providerVehicleKindFromLegacy(row.rb_tipo);
    if (!kind) {
      held.push({ sourceTable: "reboques", sourceKey, reason: "unknown_type" });
      continue;
    }
    const supplierSourceKey = nonZeroKey(row.rb_auto_socorro);
    if (!supplierSourceKey) {
      held.push({ sourceTable: "reboques", sourceKey, reason: "missing_supplier" });
      continue;
    }
    vehicles.push({
      sourceKey,
      plate,
      plateOriginal,
      kind,
      supplierSourceKey,
      isActive: !isDeleted(row.rb_apagado),
      branchCode: nonZeroKey(row.rb_empresa),
    });
  }
  return { vehicles, held };
}

// ── Veículos autorizados a transportar → validade no ProviderVehicle do reboque ─────────────────

export type PlannedProviderVehicleAuthorization = {
  readonly sourceKey: string;
  readonly plate: string;
  readonly plateOriginal: string;
  readonly authorizedUntil: Date | null;
  readonly revoked: boolean;
  /** Empresa antiga que deu a autorização; nulo = linha sem empresa, que não autoriza. */
  readonly companyCode: string | null;
  /** Placa do caminhão transportador: o sistema velho também a aceitava, o ERP só avisa. */
  readonly truckPlate: string | null;
};

export type LegacyProviderVehicleAuthorizationsPlan = {
  readonly authorizations: readonly PlannedProviderVehicleAuthorization[];
  readonly held: readonly HeldM09Row[];
};

export function planLegacyProviderVehicleAuthorizations(rows: readonly LegacyM09Row[]): LegacyProviderVehicleAuthorizationsPlan {
  const authorizations: PlannedProviderVehicleAuthorization[] = [];
  const held: HeldM09Row[] = [];
  for (const row of rows) {
    const sourceKey = requiredKey(row.va_id, "legacy_veiculo_autorizado_source_key_missing");
    const plateOriginal = text(row.va_placa_reboque) ?? "";
    const plate = normalizeLegacyPlate(row.va_placa_reboque);
    if (!plate) {
      held.push({ sourceTable: "veiculos_autorizados", sourceKey, reason: "invalid_plate" });
      continue;
    }
    const rawUntil = text(row.va_liberado_ate);
    let authorizedUntil: Date | null = null;
    if (rawUntil) {
      authorizedUntil = legacyBusinessDate(rawUntil);
      if (!authorizedUntil) {
        held.push({ sourceTable: "veiculos_autorizados", sourceKey, reason: "date_impossible" });
        continue;
      }
    }
    authorizations.push({
      sourceKey,
      plate,
      plateOriginal,
      authorizedUntil,
      // O sistema velho só lê a linha marcada com N; qualquer outra marca conta como apagada.
      revoked: text(row.va_apagado)?.toUpperCase() !== "N",
      companyCode: nonZeroKey(row.va_empresa),
      truckPlate: normalizeLegacyPlate(row.va_placa),
    });
  }
  return { authorizations, held };
}

export type ConsolidatedProviderVehicleAuthorization = {
  readonly plate: string;
  readonly sourceKeys: readonly string[];
  /** A data com que cada linha contribui; nula na linha apagada ou sem data. */
  readonly rows: readonly { readonly sourceKey: string; readonly authorizedUntil: Date | null }[];
  /** Nulo = sem autorização: o reboque não retira veículo. */
  readonly authorizedUntil: Date | null;
  readonly branchConflict: boolean;
  /** No máximo um aviso por linha, com os motivos juntos. */
  readonly reviews: readonly { readonly sourceKey: string; readonly reason: string }[];
};

/**
 * Uma decisão por placa, sem depender da ordem das linhas. `branchBySourceKey` só tem as linhas cuja empresa tem
 * de-para aprovado nesta organização; as outras não autorizam.
 */
export function consolidateLegacyProviderVehicleAuthorizations(
  authorizations: readonly PlannedProviderVehicleAuthorization[],
  branchBySourceKey: ReadonlyMap<string, string>,
): readonly ConsolidatedProviderVehicleAuthorization[] {
  const byPlate = new Map<string, PlannedProviderVehicleAuthorization[]>();
  for (const row of authorizations) {
    if (!branchBySourceKey.has(row.sourceKey)) continue;
    byPlate.set(row.plate, [...(byPlate.get(row.plate) ?? []), row]);
  }
  return [...byPlate].map(([plate, group]) => {
    const active = group.filter((row) => !row.revoked);
    const dated = active.filter((row) => row.authorizedUntil !== null);
    const days = dated.map((row) => row.authorizedUntil!.getTime());
    const branchConflict = new Set(dated.map((row) => branchBySourceKey.get(row.sourceKey))).size > 1;
    const mixedCompanies = new Set(dated.map((row) => row.companyCode)).size > 1;
    const reviews = active.flatMap((row) => {
      const reasons: string[] = [];
      if (days.length === 0) reasons.push("Autorização ativa sem data: o reboque fica sem autorização.");
      if (row.authorizedUntil && mixedCompanies) reasons.push("Placa autorizada por mais de uma empresa antiga: confira a validade.");
      if (row.authorizedUntil && row.truckPlate && row.truckPlate !== plate) {
        reasons.push("O sistema velho também aceitava a placa do caminhão: no ERP só a do reboque autoriza.");
      }
      return reasons.length > 0 ? [{ sourceKey: row.sourceKey, reason: reasons.join(" ") }] : [];
    });
    return {
      plate,
      sourceKeys: group.map((row) => row.sourceKey),
      rows: group.map((row) => ({ sourceKey: row.sourceKey, authorizedUntil: row.revoked ? null : row.authorizedUntil })),
      authorizedUntil: branchConflict || days.length === 0 ? null : new Date(Math.max(...days)),
      branchConflict,
      reviews,
    };
  });
}

// ── Motoristas terceirizados → TowDriver (sem obrigar conta de usuário) ─────────────────────────

export type PlannedTowDriver = {
  readonly sourceKey: string;
  readonly supplierSourceKey: string;
  readonly usualPlate: string | null;
  readonly isActive: boolean;
  readonly branchCode: string | null;
};

export type LegacyTowDriversPlan = {
  readonly drivers: readonly PlannedTowDriver[];
  readonly held: readonly HeldM09Row[];
};

export function planLegacyTowDrivers(rows: readonly LegacyM09Row[]): LegacyTowDriversPlan {
  const drivers: PlannedTowDriver[] = [];
  const held: HeldM09Row[] = [];
  for (const row of rows) {
    const sourceKey = requiredKey(row.mt_id, "legacy_motorista_source_key_missing");
    const supplierSourceKey = nonZeroKey(row.mt_auto_socorro);
    if (!supplierSourceKey) {
      held.push({ sourceTable: "motoristas", sourceKey, reason: "missing_supplier" });
      continue;
    }
    const rawPlate = text(row.mt_placa);
    let usualPlate: string | null = null;
    if (rawPlate) {
      usualPlate = normalizeLegacyPlate(row.mt_placa);
      if (!usualPlate) {
        held.push({ sourceTable: "motoristas", sourceKey, reason: "invalid_plate" });
        continue;
      }
    }
    drivers.push({
      sourceKey,
      supplierSourceKey,
      usualPlate,
      isActive: !isDeleted(row.mt_apagado),
      branchCode: nonZeroKey(row.mt_empresa),
    });
  }
  return { drivers, held };
}

// ── Autoridades → AuthorityCredential (nasce SUSPENDED; provisionamento real é do bloco 02) ─────

export type PlannedAuthorityCredential = {
  readonly sourceKey: string;
  readonly username: string;
  readonly agentName: string;
  readonly registrationNumber: string | null;
  readonly functionalCard: string | null;
  /** Cadeia de resolução por id, na ordem órgão → delegacia → UOP → setor (nunca por nome). */
  readonly unitRefs: readonly { readonly sourceTable: string; readonly sourceKey: string }[];
  readonly isActive: boolean;
  readonly branchCode: string | null;
};

export type LegacyAuthorityCredentialsPlan = {
  readonly credentials: readonly PlannedAuthorityCredential[];
  readonly held: readonly HeldM09Row[];
};

export function planLegacyAuthorityCredentials(rows: readonly LegacyM09Row[]): LegacyAuthorityCredentialsPlan {
  const credentials: PlannedAuthorityCredential[] = [];
  const held: HeldM09Row[] = [];
  for (const row of rows) {
    const sourceKey = requiredKey(row.au_id, "legacy_autoridade_source_key_missing");
    const agentName = text(row.au_descricao);
    if (!agentName) {
      held.push({ sourceTable: "autoridades", sourceKey, reason: "missing_name" });
      continue;
    }
    const unitRefs = [
      { sourceTable: "orgaos", sourceKey: nonZeroKey(row.au_orgao) },
      { sourceTable: "delegacias", sourceKey: nonZeroKey(row.au_delegacia) },
      { sourceTable: "uop", sourceKey: nonZeroKey(row.au_uop) },
      { sourceTable: "setores", sourceKey: nonZeroKey(row.au_setor) },
    ].filter((ref): ref is { sourceTable: string; sourceKey: string } => ref.sourceKey !== null);
    credentials.push({
      sourceKey,
      username: `agente-${sourceKey}`,
      agentName,
      registrationNumber: text(row.au_registro) ?? null,
      functionalCard: text(row.au_cart_funcional) ?? null,
      unitRefs,
      isActive: !isDeleted(row.au_apagado),
      branchCode: nonZeroKey(row.au_empresa),
    });
  }
  return { credentials, held };
}

// ── Chamados de remoção → WorkOrder (+ posição do motorista quando houver conta) ────────────────

export type PlannedRemovalCall = {
  readonly sourceKey: string;
  readonly code: string;
  readonly status: WorkOrderStatus;
  readonly requestedAt: Date | null;
  readonly occurrenceType: string | null;
  readonly removalReason: string | null;
  readonly address: string | null;
  readonly citySourceKey: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly kmToDelivery: string | null;
  readonly authoritySourceKey: string | null;
  readonly driverSourceKey: string | null;
  readonly driverPosition: {
    readonly latitude: string | null;
    readonly longitude: string | null;
    readonly latitudeAtual: string | null;
    readonly longitudeAtual: string | null;
    readonly kmAteChegada: string | null;
  };
  readonly branchCode: string | null;
};

export type LegacyRemovalCallsPlan = {
  readonly calls: readonly PlannedRemovalCall[];
  readonly held: readonly HeldM09Row[];
};

export function planLegacyRemovalCalls(rows: readonly LegacyM09Row[]): LegacyRemovalCallsPlan {
  const calls: PlannedRemovalCall[] = [];
  const held: HeldM09Row[] = [];
  for (const row of rows) {
    const sourceKey = requiredKey(row.at_id, "legacy_atendimento_source_key_missing");
    const status = convertLegacyCallStatus({
      aberto: row.at_aberto,
      emAtendimento: row.at_em_atendimento,
      chegou: row.at_chegou,
    });
    if (!status) {
      held.push({ sourceTable: "atendimento", sourceKey, reason: "ambiguous_state" });
      continue;
    }
    const rawDate = text(row.at_data);
    const rawTime = text(row.at_hora);
    let requestedAt: Date | null = null;
    if (rawDate || rawTime) {
      requestedAt = legacyCallInstant(row.at_data, row.at_hora);
      if (!requestedAt) {
        held.push({ sourceTable: "atendimento", sourceKey, reason: "date_impossible" });
        continue;
      }
    }
    calls.push({
      sourceKey,
      code: `LEG-CHM-${sourceKey}`,
      status,
      requestedAt,
      occurrenceType: text(row.at_tipo_ocorrencia) ?? null,
      removalReason: null,
      address: text(row.at_endereco) ?? null,
      citySourceKey: nonZeroKey(row.at_cidade),
      latitude: decimalText(row.at_autoridade_latitude),
      longitude: decimalText(row.at_autoridade_longitude),
      kmToDelivery: nonNegativeDecimalText(row.at_km_ate_entrega),
      authoritySourceKey: nonZeroKey(row.at_autoridade),
      driverSourceKey: nonZeroKey(row.at_motorista),
      driverPosition: {
        latitude: decimalText(row.at_motorista_latitude),
        longitude: decimalText(row.at_motorista_longitude),
        latitudeAtual: decimalText(row.at_motorista_latitude_atual),
        longitudeAtual: decimalText(row.at_motorista_longitude_atual),
        kmAteChegada: nonNegativeDecimalText(row.at_km_ate_chegada),
      },
      branchCode: nonZeroKey(row.at_empresa),
    });
  }
  return { calls, held };
}

// ── Colunas do M09 em veiculos (motivo/origem/destino/UF) → WorkOrder do processo ───────────────

export type PlannedVeiculoCallFields = {
  readonly sourceKey: string;
  readonly removalReason: string | null;
  readonly originCity: string | null;
  readonly destinationCity: string | null;
  readonly originState: string | null;
  readonly destinationState: string | null;
};

export type LegacyVeiculoCallFieldsPlan = {
  readonly fields: readonly PlannedVeiculoCallFields[];
  readonly held: readonly HeldM09Row[];
};

export function planLegacyVeiculoCallFields(rows: readonly LegacyM09Row[]): LegacyVeiculoCallFieldsPlan {
  const fields: PlannedVeiculoCallFields[] = [];
  const held: HeldM09Row[] = [];
  for (const row of rows) {
    if (isLegacyRowDeleted("veiculos", row)) continue;
    const sourceKey = requiredKey(row.ve_id, "legacy_veiculo_source_key_missing");
    fields.push({
      sourceKey,
      removalReason: text(row.ve_motivo_chamado) ?? null,
      originCity: text(row.ve_cid_origem) ?? null,
      destinationCity: text(row.ve_cid_destino) ?? null,
      originState: uf(row.ve_uf_origem),
      destinationState: uf(row.ve_uf_destino),
    });
  }
  return { fields, held };
}

// ── atendimento_seguradora: só histórico/espera (P-M09-06=A; sem trabalho novo) ─────────────────

export type LegacySeguradoraPlan = {
  readonly archivedKeys: readonly string[];
  readonly held: readonly HeldM09Row[];
};

export function planLegacySeguradoraRows(rows: readonly LegacyM09Row[]): LegacySeguradoraPlan {
  const archivedKeys: string[] = [];
  const held: HeldM09Row[] = [];
  for (const row of rows) {
    const sourceKey = requiredKey(row.at_id, "legacy_atendimento_seguradora_source_key_missing");
    const rawDate = text(row.at_data);
    if (rawDate && !legacyBusinessDate(rawDate)) {
      held.push({ sourceTable: "atendimento_seguradora", sourceKey, reason: "date_impossible" });
      continue;
    }
    archivedKeys.push(sourceKey);
  }
  return { archivedKeys, held };
}

// ── utilitários ─────────────────────────────────────────────────────────────────────────────────

function requiredKey(value: unknown, reason: string): string {
  const normalized = key(value);
  if (!normalized) throw new Error(reason);
  return normalized;
}

function key(value: unknown): string | undefined {
  const normalized = value === null || value === undefined ? "" : String(value).trim();
  return normalized || undefined;
}

export function nonZeroKey(value: unknown): string | null {
  const normalized = key(value);
  return normalized && normalized !== "0" ? normalized : null;
}

export function text(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const normalized = String(value).trim();
  return normalized || undefined;
}

export function isDeleted(value: unknown): boolean {
  return typeof value === "string" && value.trim().toUpperCase() === "S";
}

export function decimalText(value: unknown): string | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const normalized = String(value).trim().replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(normalized) ? normalized : null;
}

export function nonNegativeDecimalText(value: unknown): string | null {
  const normalized = decimalText(value);
  if (normalized === null) return null;
  return normalized.startsWith("-") ? null : normalized;
}

export function uf(value: unknown): string | null {
  const normalized = text(value)?.toUpperCase();
  return normalized && /^[A-Z]{2}$/.test(normalized) ? normalized : null;
}
