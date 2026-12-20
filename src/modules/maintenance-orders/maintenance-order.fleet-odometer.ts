import type { Prisma, PrismaClient } from "@prisma/client";

import { normalizeModuleKeys } from "../platform/platform-modules.service.js";

/**
 * B-FROTA-TRACCAR-KM — resolução HONESTA do odômetro de frota a partir de três
 * proveniências: histórico MANUAL (manutenção/abastecimento), sugestão já calculada
 * e a MAIOR amostra VÁLIDA de telemetria Traccar (`vehicles` + `telemetry` ligados,
 * vínculo inequívoco). Regras invariáveis (CA-03..CA-09):
 *  - Telemetria só participa quando `vehicles` E `telemetry` estão habilitados (CA-03).
 *  - O odômetro NUNCA regride: só uma amostra ESTRITAMENTE maior vira sugestão (CA-05).
 *  - Km MANUAL é SOBERANO: digitado, nunca é sobrescrito pela sugestão (CA-06).
 *  - Falha/quarentena da leitura NÃO escreve nada e devolve o fallback manual (CA-09).
 *
 * Este módulo é PURO (sem acesso a banco no corpo principal): a leitura de telemetria
 * entra por injeção (`listTraccarOdometerSamples`) ou pela função `*Prisma` abaixo.
 */

/** Odômetro em km, obtido por divisão INTEIRA de metros (BigInt) — nunca arredonda para cima. */
export function metersToKm(meters: bigint): number {
  return Number(meters / 1000n);
}

export type TraccarOdometerSample = {
  readonly vehicleId: string;
  /** odometer_m — preferido (mais preciso). */
  readonly odometerMeters: bigint | null;
  /** total_distance_m — fallback quando odometer_m é ausente. */
  readonly totalDistanceMeters: bigint | null;
  readonly occurredAt: Date;
};

export type FleetOdometerSource = "fuel_log" | "maintenance_order" | "traccar";

export type FleetOdometerSuggestion = {
  readonly suggestedOdometer: number;
  readonly source: FleetOdometerSource;
  /** Carimbo da amostra de telemetria que originou a sugestão (null p/ manual). */
  readonly recordedAt: Date | null;
};

/** A maior medição VÁLIDA de uma amostra: odometer_m em km, senão total_distance_m em km. */
export function traccarSampleKm(sample: TraccarOdometerSample): number {
  if (sample.odometerMeters !== null && sample.odometerMeters > 0n) {
    return metersToKm(sample.odometerMeters);
  }

  return sample.totalDistanceMeters !== null ? metersToKm(sample.totalDistanceMeters) : 0;
}

export type FleetOdometerSuggestionDeps = {
  readonly enabledModulesForTenant: () => Promise<readonly string[]>;
  readonly listTraccarOdometerSamples: (vehicleId: string) => Promise<readonly TraccarOdometerSample[]>;
  readonly manualOdometer: number | undefined;
  readonly manualSource?: Extract<FleetOdometerSource, "fuel_log" | "maintenance_order">;
};

/**
 * CA-03..CA-09 — sugestão de odômetro para uma viatura. `manualOdometer` é o MÁXIMO já
 * registrado em manutenção/abastecimento (histórico manual). A telemetria só entra quando
 * os DOIS módulos estão ligados; a amostra só vence se for ESTRITAMENTE maior (monotônico).
 */
export async function resolveFleetOdometerSuggestion(
  vehicleId: string,
  deps: FleetOdometerSuggestionDeps,
): Promise<FleetOdometerSuggestion | null> {
  const manualOdometer = deps.manualOdometer;
  const modules = normalizeModuleKeys(await deps.enabledModulesForTenant());
  const hasVehicles = modules.includes("vehicles");
  const hasTelemetry = modules.includes("telemetry");

  const manualSuggestion: FleetOdometerSuggestion | null =
    manualOdometer !== undefined
      ? { suggestedOdometer: manualOdometer, source: deps.manualSource ?? "maintenance_order", recordedAt: null }
      : null;

  // CA-03 — participação da telemetria exige os DOIS módulos (porta AND).
  if (hasVehicles && hasTelemetry) {
    try {
      const samples = await deps.listTraccarOdometerSamples(vehicleId);
      let best = manualSuggestion;
      let current = manualSuggestion?.suggestedOdometer ?? -Infinity;

      for (const sample of samples) {
        const candidate = traccarSampleKm(sample);
        // CA-05 — nunca regride: só amostra ESTRITAMENTE maior substitui.
        if (candidate > current) {
          current = candidate;
          best = { suggestedOdometer: candidate, source: "traccar", recordedAt: sample.occurredAt };
        }
      }

      return best;
    } catch {
      // CA-09 — falha/quarentena preserva o evento (nada é escrito) e devolve o manual.
      return manualSuggestion;
    }
  }

  return manualSuggestion;
}

/**
 * CA-06 — km MANUAL é SOBERANO. Combina o km digitado pelo usuário com a sugestão derivada:
 * se o usuário digitou um valor, ele vence; senão, pré-preenche com a sugestão.
 */
export function resolveFleetEffectiveOdometer(
  manualOdometer: number | undefined,
  suggestedOdometer: number | undefined,
): number | undefined {
  return manualOdometer ?? suggestedOdometer;
}

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

function mapTraccarSample(row: {
  readonly vehicle_id: string;
  readonly odometer_m: bigint | null;
  readonly total_distance_m: bigint | null;
  readonly occurred_at: Date;
}): TraccarOdometerSample {
  return {
    vehicleId: row.vehicle_id,
    odometerMeters: row.odometer_m,
    totalDistanceMeters: row.total_distance_m,
    occurredAt: row.occurred_at,
  };
}

/**
 * B-TRC-02 — leitura POR VIATURA das amostras de telemetria (sugestão da viatura).
 * Predicado composto (tenant + vehicle). Chamado sob `withTenantRls` nas rotas.
 */
export async function listVehicleTraccarOdometerSamplesPrisma(
  client: PrismaExecutor,
  tenantId: string,
  vehicleId: string,
): Promise<readonly TraccarOdometerSample[]> {
  const rows = await client.vehicleTelemetryEvent.findMany({
    where: {
      tenant_id: tenantId,
      vehicle_id: vehicleId,
      kind: "sample",
      OR: [{ odometer_m: { not: null } }, { total_distance_m: { not: null } }],
    },
    orderBy: [{ occurred_at: "desc" }],
    select: {
      vehicle_id: true,
      odometer_m: true,
      total_distance_m: true,
      occurred_at: true,
    },
  });

  return rows.map(mapTraccarSample);
}

/**
 * CA-08 — leitura TENANT-WIDE das amostras de telemetria (alimenta o produtor de alerta).
 * O predicado `tenant_id` É a fronteira de isolamento: sob a conexão admin (isenta de RLS),
 * remover este predicado vaza amostras de outras organizações.
 */
export async function listTenantTraccarOdometerSamplesPrisma(
  client: PrismaExecutor,
  tenantId: string,
): Promise<readonly TraccarOdometerSample[]> {
  const rows = await client.vehicleTelemetryEvent.findMany({
    where: {
      tenant_id: tenantId,
      kind: "sample",
      OR: [{ odometer_m: { not: null } }, { total_distance_m: { not: null } }],
    },
    orderBy: [{ occurred_at: "desc" }],
    select: {
      vehicle_id: true,
      odometer_m: true,
      total_distance_m: true,
      occurred_at: true,
    },
  });

  return rows.map(mapTraccarSample);
}

export type FleetEffectiveOdometerDeps = {
  readonly enabledModulesForTenant: () => Promise<readonly string[]>;
  readonly listTenantTraccarOdometerSamples: () => Promise<readonly TraccarOdometerSample[]>;
  readonly manualOdometerByVehicle: (vehicleIds: readonly string[]) => Promise<ReadonlyMap<string, number>>;
};

/**
 * CA-07 — odômetro EFETIVO por viatura para o produtor de alerta: max(manual, maior amostra
 * tenant-wide de telemetria). NUNCA escreve em maintenance_orders nem em telemetria (histórico
 * imutável — a sugestão só alimenta metadados do alerta e o pré-preenchimento).
 */
export async function resolveFleetEffectiveOdometerByVehicle(
  vehicleIds: readonly string[],
  deps: FleetEffectiveOdometerDeps,
): Promise<ReadonlyMap<string, number>> {
  const [manualByVehicle, modules] = await Promise.all([
    deps.manualOdometerByVehicle(vehicleIds),
    deps.enabledModulesForTenant(),
  ]);
  const enabled = normalizeModuleKeys(modules);
  const traccarSamples = enabled.includes("vehicles") && enabled.includes("telemetry")
    ? await deps.listTenantTraccarOdometerSamples()
    : [];

  const effective = new Map<string, number>();
  for (const vehicleId of vehicleIds) {
    const manualKm = manualByVehicle.get(vehicleId);
    let traccarMax = -Infinity;
    for (const sample of traccarSamples) {
      if (sample.vehicleId !== vehicleId) continue;
      const km = traccarSampleKm(sample);
      if (km > traccarMax) traccarMax = km;
    }

    const best = Math.max(manualKm ?? -Infinity, traccarMax);
    if (Number.isFinite(best)) effective.set(vehicleId, best);
  }

  return effective;
}

export type FleetAlertsEffectiveOdometerResolver = (
  vehicleIds: readonly string[],
) => Promise<ReadonlyMap<string, number>>;

/**
 * CA-07 — resolvedor PADRÃO do produtor de alerta (fleet-alerts.runner). O manual vem do repositório de
 * manutenção; a telemetria é lida tenant-wide sob RLS (memória → vazio). Nunca escreve.
 */
export async function createDefaultFleetAlertsEffectiveOdometerResolver(
  tenantId: string,
  manualOdometerByVehicle: (vehicleIds: readonly string[]) => Promise<ReadonlyMap<string, number>>,
): Promise<FleetAlertsEffectiveOdometerResolver> {
  return async (vehicleIds) =>
    resolveFleetEffectiveOdometerByVehicle(vehicleIds, {
      manualOdometerByVehicle,
      enabledModulesForTenant: async () => {
        try {
          const { createCoreSaasService } = await import("../core-saas/core-saas-runtime.js");
          const core = await createCoreSaasService();
          const tenant = await core.getTenantForActor(tenantId, tenantId);
          return tenant.modules;
        } catch {
          return [];
        }
      },
      listTenantTraccarOdometerSamples: async () => {
        try {
          const { withTenantRls } = await import("../../database/rls.js");
          const { prisma } = await import("../../database/prisma.js");

          return await withTenantRls(prisma, tenantId, (tx) =>
            listTenantTraccarOdometerSamplesPrisma(tx, tenantId),
          );
        } catch {
          return [];
        }
      },
    });
}
