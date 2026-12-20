import { env } from "../../../config/env.js";
import {
  InMemoryProviderReconciliationRepository,
  type OpenProviderReconciliation,
  type ProviderReconciliation,
  type ProviderReconciliationRepository,
} from "./provider-reconciliation.repository.js";

export class ProviderReconciliationError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "ProviderReconciliationError";
    this.statusCode = statusCode;
    this.code = code;
    this.reason = code;
  }
}

export class ProviderReconciliationService {
  constructor(private readonly repository: ProviderReconciliationRepository, private readonly clock = () => new Date()) {}

  list(): Promise<readonly ProviderReconciliation[]> { return this.repository.list(); }

  async get(id: string): Promise<ProviderReconciliation> {
    const row = await this.repository.get(id);
    if (!row) throw new ProviderReconciliationError(404, "reconciliation_not_found", "Provider reconciliation was not found.");
    return row;
  }

  async recordFeeDifference(input: Omit<OpenProviderReconciliation, "reason" | "differenceCents">): Promise<ProviderReconciliation | null> {
    if (input.actualProviderFeeCents === input.expectedProviderFeeCents) return null;
    const reason = input.actualProviderFeeCents === null ? "provider_fee_missing" : "provider_fee_mismatch";
    const differenceCents = input.actualProviderFeeCents === null ? null : input.actualProviderFeeCents - input.expectedProviderFeeCents;
    return this.repository.openOrUpdate({ ...input, reason, differenceCents }, this.clock());
  }

  async decide(id: string, actorId: string | null, note: unknown): Promise<ProviderReconciliation> {
    if (!actorId) throw new ProviderReconciliationError(403, "platform_actor_required", "A platform actor is required.");
    if (typeof note !== "string" || note.trim().length < 3 || note.trim().length > 500) {
      throw new ProviderReconciliationError(422, "invalid_decision_note", "A decision note between 3 and 500 characters is required.");
    }
    try {
      const row = await this.repository.close(id, actorId, note.trim(), this.clock());
      if (!row) throw new ProviderReconciliationError(404, "reconciliation_not_found", "Provider reconciliation was not found.");
      return row;
    } catch (error) {
      if ((error as { code?: string }).code === "reconciliation_already_closed") {
        throw new ProviderReconciliationError(409, "reconciliation_already_closed", "Provider reconciliation is already closed.");
      }
      throw error;
    }
  }
}

let memory = new InMemoryProviderReconciliationRepository();
let prismaService: Promise<ProviderReconciliationService> | undefined;

export function resetProviderReconciliationRuntimeForTests(): void { memory = new InMemoryProviderReconciliationRepository(); prismaService = undefined; }

export async function createDefaultProviderReconciliationService(): Promise<ProviderReconciliationService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new ProviderReconciliationService(memory);
  prismaService ??= Promise.all([
    import("../../../database/prisma.js"),
    import("./provider-reconciliation.prisma.js"),
  ]).then(([database, repository]) => new ProviderReconciliationService(new repository.PrismaProviderReconciliationRepository(database.prisma)));
  return prismaService;
}
