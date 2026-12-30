import { Prisma, type PrismaClient } from "@prisma/client";
import { createLogger } from "../../infra/logging/logger.js";

import { env } from "../../config/env.js";
import { createDefaultImpoundService, type ImpoundService } from "./impound.service.js";

// Ω5P PR-06 (D-Ω5P-REC-03) — SWEEP de reconciliação OS→custódia (a GARANTIA de durabilidade, RN-CUS-05). Espelha
// runScheduledNotificationScan: reenfileiramento de 60s pelo worker in-process (SEM node-cron). O transacional-
// na-conclusão-da-OS foi REJEITADO (acopla o caminho genérico work-order.changeStatus + barramento best-effort).
export const IMPOUND_RECONCILE_SCAN_INTERVAL_MS = 60_000;

// P-VARREDURA-RECONCILIA-ENVENENADA — a varredura percorre TODAS as OS candidatas por cursor estável
// (completed_at, id), em páginas desta ordem. Antes, LIMIT 500 SEM página deixava a OS de remoção do 501.º em
// diante para trás; um candidato ruim (try/catch por linha) ocupava uma vaga do teto e a varredura envenenava.
const IMPOUND_RECONCILE_PAGE = 500;

const logger = createLogger();

type RemovalCandidate = {
  readonly id: string;
  readonly code: string;
  readonly completed_at: Date | null;
  readonly custody_profile_id: string;
  // B-CADASTROS-COMPLETOS F2 — pátio obrigatório da OS (filtrado por AND wo.yard_id IS NOT NULL): o processo
  // que a varredura abre nasce com esse pátio e a filial dele (lida no openFromRemovalAtomic).
  readonly yard_id: string;
  // Ω-VID PR-05 — payload livre da OS (JSON): fonte dos hints do veículo {plate, vehicle, color} p/ semear a
  // identidade AGREGADORA na abertura. Pode ser null/qualquer forma (validado por extractVehicleHints).
  readonly service_details: unknown;
  // Proprietário completado na triagem, lido do pedido que originou a OS (nunca de service_details).
  readonly owner_name: string | null;
  // se houver processo, seu id: `null` = OS sem processo (abrir).
  readonly process_id: string | null;
  readonly process_status: string | null;
};

// Ω-VID PR-05 — hints do veículo extraídos de WorkOrder.service_details (payload LIVRE, sem forma garantida).
// Só strings não-vazias entram; qualquer outra forma cai fora (o guard de placa e o ramo unidentified cobrem o resto).
type VehicleHints = {
  readonly plate?: string;
  readonly vehicle?: string;
  readonly color?: string;
  readonly chassis?: string;
  readonly renavam?: string;
  readonly removalDocumentNumber?: string;
  readonly driverName?: string;
};

function extractVehicleHints(serviceDetails: unknown): VehicleHints {
  if (serviceDetails === null || typeof serviceDetails !== "object" || Array.isArray(serviceDetails)) return {};
  const record = serviceDetails as Record<string, unknown>;
  return {
    plate: readStringHint(record.plate),
    vehicle: readStringHint(record.vehicle),
    color: readStringHint(record.color),
    chassis: readStringHint(record.chassis ?? record.chassi),
    renavam: readStringHint(record.renavam),
    removalDocumentNumber: readStringHint(record.removal_document_number ?? record.removalDocumentNumber ?? record.documento_remocao),
    driverName: readStringHint(record.driver_name ?? record.driverName ?? record.motorista),
  };
}

function readStringHint(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

// Varredura recorrente: por tenant ATIVO, reconcilia as OS de remoção concluídas sem custódia. Só roda em modo
// prisma (o worker é gated por flag + persistence=prisma). O(tenants) v1 (poucos tenants). F-4: cada tenant é
// isolado por try/catch — um tenant que lance NÃO derruba a varredura dos demais.
export async function runImpoundReconcileScan(now: Date = new Date()): Promise<number> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return 0;
  const { prisma } = await import("../../database/prisma.js");
  const tenants = await prisma.tenant.findMany({ where: { status: "active" }, select: { id: true } });
  const service = await createDefaultImpoundService();
  let opened = 0;
  for (const tenant of tenants) {
    try {
      opened += await reconcileTenantRemovals(prisma, tenant.id, service, now);
    } catch (error) {
      logger.warn({ tenantId: tenant.id, err: errorReason(error) }, "impound.reconcile-removals: tenant sweep failed; skipping");
    }
  }
  return opened;
}

// Reconcilia UM tenant (RLS-escopado). A abertura de custódia é 100% CONTINGENTE a `sc.custody_profile_id` — o
// ÚNICO marcador origem-agnóstico de "esta OS abre custódia" (D-Ω5P-REC-04). NÃO há sinal INDEPENDENTE de
// "remoção" no modelo (service_type é soft-enum configurável por org; WorkOrder não tem flag de remoção), então
// não existe "lacuna" observável a registrar: uma OS sem custody_profile_id simplesmente não é, por config, uma
// OS que abre custódia. O candidato cobre UM caso: OS sem processo → abre atômico (Em remoção); a chegada é
// confirmada depois (FSM IN_REMOVAL→RECEPTION). Idempotência do (i)
// pelo índice PARCIAL único (tenant, service_order) → 409 ENGOLIDO. Ator = SISTEMA (fora do RBAC HTTP). F-4:
// try/catch POR candidato isola o raio de dano de um candidato que lance.
export async function reconcileTenantRemovals(
  prismaClient: PrismaClient,
  tenantId: string,
  service: ImpoundService,
  now: Date,
): Promise<number> {
  const { withTenantRls } = await import("../../database/rls.js");
  let opened = 0;
  let after: { at: Date; id: string } | undefined;
  for (;;) {
    const candidates = await withTenantRls(prismaClient, tenantId, (tx) =>
      tx.$queryRaw<RemovalCandidate[]>`
        SELECT wo.id, wo.code, wo.completed_at, wo.service_details, sc.custody_profile_id, wo.yard_id, ip.id AS process_id, ip.status AS process_status,
               (SELECT r.owner_name FROM authority_removal_requests r
                WHERE r.tenant_id = wo.tenant_id AND r.work_order_id = wo.id AND r.owner_name IS NOT NULL
                ORDER BY r.requested_at DESC, r.id LIMIT 1) AS owner_name
        FROM work_orders wo
        JOIN service_catalog sc ON sc.tenant_id = wo.tenant_id AND sc.id = wo.service_catalog_id
        LEFT JOIN impound_processes ip ON ip.tenant_id = wo.tenant_id AND ip.service_order_id = wo.id
        WHERE wo.tenant_id = ${tenantId}::uuid
          AND wo.status = 'completed'
          AND sc.custody_profile_id IS NOT NULL
          AND wo.yard_id IS NOT NULL
          AND ip.id IS NULL
          ${after === undefined ? Prisma.empty : Prisma.sql`AND (wo.completed_at, wo.id) > (${after.at}::timestamptz, ${after.id}::uuid)`}
        ORDER BY wo.completed_at ASC NULLS LAST, wo.id ASC
        LIMIT ${IMPOUND_RECONCILE_PAGE}
      `,
    );
    for (const candidate of candidates) {
      const completedAt = candidate.completed_at ?? now; // referência t0 da OS (art. 21 §1º)
      try {
        if (candidate.process_id === null) {
          // (i) OS sem processo → abre custódia ATÔMICA. Origem NEUTRA white-label (sem PII — só o código da OS).
          const originAuthority = `Solicitação de remoção (OS ${candidate.code})`;
          // Ω-VID PR-05 — hints do veículo p/ semear a identidade AGREGADORA na MESMA tx da abertura (o guard de
          // placa + o ramo unidentified vivem no repositório; aqui só extraímos e encaminhamos).
          const hints = extractVehicleHints(candidate.service_details);
          const result = await service.openFromRemoval({
            tenantId,
            serviceOrderId: candidate.id,
            profileId: candidate.custody_profile_id,
            originAuthority,
            completedAt,
            yardId: candidate.yard_id,
            vehiclePlate: hints.plate,
            vehicleModel: hints.vehicle,
            vehicleColor: hints.color,
            vehicleChassis: hints.chassis,
            vehicleRenavam: hints.renavam,
            removalDocumentNumber: hints.removalDocumentNumber,
            driverName: hints.driverName,
            ownerName: candidate.owner_name ?? undefined,
          });
          if (result.opened) opened += 1;
        }
      } catch (error) {
        logger.warn(
          { tenantId, workOrderCode: candidate.code, processId: candidate.process_id, err: errorReason(error) },
          "impound.reconcile-removals: candidate failed; skipping",
        );
      }
    }
    if (candidates.length < IMPOUND_RECONCILE_PAGE) break;
    const last = candidates[candidates.length - 1]!;
    after = { at: last.completed_at ?? now, id: last.id };
  }
  return opened;
}

// Extrai um motivo/curto sem PII para o log (reason do ImpoundError ou o nome do erro).
function errorReason(error: unknown): string {
  if (error && typeof error === "object" && "reason" in error) {
    return String((error as { reason?: unknown }).reason ?? "error");
  }
  if (error instanceof Error) return error.name;
  return "error";
}
