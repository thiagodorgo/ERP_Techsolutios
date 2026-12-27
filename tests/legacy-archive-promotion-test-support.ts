// B-LEG-M14-03P — apoio dos testes da promoção auditada (registro histórico encerrado → processo novo
// no domínio vivo). Tudo sintético: nenhum dado real de pessoa, placa, CPF ou valor (§B2 item 8 e
// regra 5 das lições dos braços).
import type { HistoricalRecord, Prisma } from "@prisma/client";

import type {
  LegacyArchivePromotionRepository,
  PromotionExecutionInput,
  PromotionExecutionResult,
} from "../src/modules/legacy-archive/legacy-archive-promotion.repository.js";
import {
  LegacyArchivePromotionConflictError,
  type LegacyPromotionRequest,
  type LegacyPromotionTarget,
} from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";
import { historicalRecord } from "./legacy-archive-test-support.js";

export const PROMOTION_RECORD_ID = "30000000-0000-4000-8000-000000000009";
export const PROMOTION_BATCH_ID = "70000000-0000-4000-8000-000000000001";
export const PROMOTION_PROFILE_ID = "50000000-0000-4000-8000-000000000001";
export const PROMOTION_YARD_ID = "60000000-0000-4000-8000-000000000001";
export const PROMOTION_OTHER_YARD_ID = "60000000-0000-4000-8000-000000000002";
export const USER_ADMIN_APPROVER = "20000000-0000-4000-8000-000000000003";
export const PROMOTION_MOTIVO = "Registro antigo reconhecido como veículo ainda sob custódia";
export const PROMOTION_PLATE = "ABC1D23";

/** Registro PROMOVÍVEL: tabela `veiculos` do sistema velho, período encerrado, classe histórica. */
export function promotableRecord(overrides: Partial<HistoricalRecord> = {}): HistoricalRecord {
  return historicalRecord({
    id: PROMOTION_RECORD_ID,
    source_table: "veiculos",
    payload_schema_version: "veiculos@1",
    payload: { v_id: 1, v_placa: PROMOTION_PLATE, v_empresa: 1, v_apagado: 0 },
    business_date: new Date("2024-03-01T12:00:00.000Z"),
    import_batch_id: PROMOTION_BATCH_ID,
    ...overrides,
  });
}

/** Alvo do processo novo na forma que o SERVIÇO recebe (camelCase, já validada). */
export function promotionTarget(overrides: Partial<LegacyPromotionTarget> = {}): LegacyPromotionTarget {
  return {
    profileId: PROMOTION_PROFILE_ID,
    yardId: PROMOTION_YARD_ID,
    vehiclePlate: PROMOTION_PLATE,
    vehicleUnidentified: false,
    originAuthority: "Autoridade sintética",
    ...overrides,
  };
}

export function promotionRequest(overrides: Partial<LegacyPromotionTarget> = {}, motivo: string = PROMOTION_MOTIVO): LegacyPromotionRequest {
  return { motivo, target: promotionTarget(overrides) };
}

/** Corpo HTTP na forma que o VALIDADOR recebe (snake_case). */
export function promotionHttpBody(
  overrides: { readonly motivo?: string; readonly recordId?: string; readonly target?: Record<string, unknown> } = {},
) {
  return {
    screen: "yard",
    record_id: overrides.recordId ?? PROMOTION_RECORD_ID,
    motivo: overrides.motivo ?? PROMOTION_MOTIVO,
    target: {
      profile_id: PROMOTION_PROFILE_ID,
      yard_id: PROMOTION_YARD_ID,
      vehicle_plate: PROMOTION_PLATE,
      vehicle_unidentified: false,
      origin_authority: "Autoridade sintética",
      ...overrides.target,
    },
  };
}

export type FakePromotionExecution = { readonly tenantId: string } & PromotionExecutionInput;

/**
 * Repositório falso da promoção. Modela as DUAS regras de uso único que o repositório real garante na
 * mesma transação: repetir a MESMA aprovação devolve o MESMO processo (`reused`); uma SEGUNDA aprovação
 * sobre o mesmo registro histórico é conflito explícito (409), nunca uma cópia silenciosa.
 */
export class FakeLegacyArchivePromotionRepository implements LegacyArchivePromotionRepository {
  yardExists: (tenantId: string, yardId: string) => Promise<boolean> = async () => true;
  readonly executions: FakePromotionExecution[] = [];
  readonly outcomes: Array<{ readonly tenantId: string; readonly approvalId?: string; readonly outcome: string; readonly metadata: Prisma.InputJsonObject }> = [];
  failNext: Error | null = null;
  private readonly links = new Map<string, { readonly approvalId: string; readonly processId: string }>();
  private sequence = 0;

  async executePromotion(tenantId: string, input: PromotionExecutionInput): Promise<PromotionExecutionResult> {
    this.executions.push({ tenantId, ...input });
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    const existing = this.links.get(input.historicalRecordId);
    if (existing) {
      if (existing.approvalId === input.approvalId) return { processId: existing.processId, reused: true };
      throw new LegacyArchivePromotionConflictError();
    }
    this.sequence += 1;
    const processId = `80000000-0000-4000-8000-0000000000${String(this.sequence).padStart(2, "0")}`;
    this.links.set(input.historicalRecordId, { approvalId: input.approvalId, processId });
    return { processId, reused: false };
  }

  async recordPromotionOutcome(
    tenantId: string,
    input: { approvalId?: string; actorUserId: string; outcome: "denied" | "expired" | "failed"; metadata: Prisma.InputJsonObject },
  ): Promise<void> {
    this.outcomes.push({ tenantId, approvalId: input.approvalId, outcome: input.outcome, metadata: input.metadata });
  }
}
