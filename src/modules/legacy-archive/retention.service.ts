import type { Prisma } from "@prisma/client";

export const LEGACY_RETENTION_CLASSES = ["fiscal", "personal", "technical"] as const;
export type LegacyRetentionClass = (typeof LEGACY_RETENTION_CLASSES)[number];

export type RetentionCandidate = {
  readonly reference: string;
  readonly role: "temporary" | "original" | "official_backup" | "historical_archive";
  readonly checksumSha256: string;
  readonly sizeBytes: bigint;
};

export type RetentionManifestEntry = {
  readonly reference: string;
  readonly checksumSha256: string;
  readonly sizeBytes: string;
  readonly result: "deleted";
};

export interface LegacyTemporaryObjectRemover {
  removeTemporary(reference: string): Promise<void>;
}

export interface LegacyRetentionOrderRepository {
  createPlanned(input: {
    readonly tenantId: string;
    readonly policyKey: string;
    readonly reason: string;
    readonly requestedBy: string;
    readonly approvedBy: string;
    readonly approvedAt: Date;
    readonly manifest: readonly Omit<RetentionManifestEntry, "result">[];
  }): Promise<{ readonly id: string }>;
  markExecuted(input: {
    readonly tenantId: string;
    readonly orderId: string;
    readonly executedAt: Date;
    readonly manifest: readonly RetentionManifestEntry[];
  }): Promise<void>;
}

export class PrismaLegacyRetentionOrderRepository implements LegacyRetentionOrderRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async createPlanned(input: Parameters<LegacyRetentionOrderRepository["createPlanned"]>[0]): Promise<{ readonly id: string }> {
    return this.tx.legacyRetentionOrder.create({
      data: {
        tenant_id: input.tenantId,
        policy_key: input.policyKey,
        reason: input.reason,
        requested_by: input.requestedBy,
        approved_by: input.approvedBy,
        approved_at: input.approvedAt,
        manifest: input.manifest as Prisma.InputJsonValue,
        created_by: input.requestedBy,
        updated_by: input.requestedBy,
      },
      select: { id: true },
    });
  }

  async markExecuted(input: Parameters<LegacyRetentionOrderRepository["markExecuted"]>[0]): Promise<void> {
    const result = await this.tx.legacyRetentionOrder.updateMany({
      where: { id: input.orderId, tenant_id: input.tenantId, state: "planned" },
      data: {
        state: "executed",
        executed_at: input.executedAt,
        manifest: input.manifest as Prisma.InputJsonValue,
      },
    });
    if (result.count !== 1) throw new LegacyRetentionError("order_not_planned");
  }
}

export class LegacyRetentionService {
  constructor(
    private readonly repository: LegacyRetentionOrderRepository,
    private readonly remover: LegacyTemporaryObjectRemover,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(input: {
    readonly tenantId: string;
    readonly policyKey: string;
    readonly reason: string;
    readonly requestedBy: string;
    readonly approvedBy: string;
    readonly approvedAt: Date;
    readonly candidates: readonly RetentionCandidate[];
  }): Promise<{ readonly orderId: string; readonly manifest: readonly RetentionManifestEntry[] }> {
    assertInput(input);
    const planned = input.candidates.map((candidate) => ({
      reference: candidate.reference,
      checksumSha256: candidate.checksumSha256,
      sizeBytes: candidate.sizeBytes.toString(),
    }));
    const order = await this.repository.createPlanned({ ...input, manifest: planned });
    const manifest: RetentionManifestEntry[] = [];
    for (const candidate of input.candidates) {
      await this.remover.removeTemporary(candidate.reference);
      manifest.push({
        reference: candidate.reference,
        checksumSha256: candidate.checksumSha256,
        sizeBytes: candidate.sizeBytes.toString(),
        result: "deleted",
      });
    }
    await this.repository.markExecuted({
      tenantId: input.tenantId,
      orderId: order.id,
      executedAt: this.now(),
      manifest,
    });
    return { orderId: order.id, manifest };
  }
}

export class LegacyRetentionError extends Error {
  constructor(readonly reason: string) {
    super(`legacy_retention_rejected:${reason}`);
    this.name = "LegacyRetentionError";
  }
}

function assertInput(input: {
  readonly tenantId: string;
  readonly policyKey: string;
  readonly reason: string;
  readonly requestedBy: string;
  readonly approvedBy: string;
  readonly approvedAt: Date;
  readonly candidates: readonly RetentionCandidate[];
}): void {
  if (!input.tenantId || !input.policyKey.trim() || !input.reason.trim()) throw new LegacyRetentionError("invalid_order");
  if (input.requestedBy === input.approvedBy) throw new LegacyRetentionError("self_approval");
  if (Number.isNaN(input.approvedAt.getTime()) || input.candidates.length === 0) throw new LegacyRetentionError("invalid_order");
  const seen = new Set<string>();
  for (const candidate of input.candidates) {
    if (candidate.role !== "temporary") throw new LegacyRetentionError("protected_object");
    if (!candidate.reference.trim() || !/^[a-f0-9]{64}$/.test(candidate.checksumSha256) || candidate.sizeBytes <= 0n) {
      throw new LegacyRetentionError("invalid_candidate");
    }
    if (seen.has(candidate.reference)) throw new LegacyRetentionError("duplicate_candidate");
    seen.add(candidate.reference);
  }
}
