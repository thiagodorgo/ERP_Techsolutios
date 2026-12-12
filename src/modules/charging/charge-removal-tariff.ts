import { isApplicableCandidate, type TariffRepository } from "../tariffs/tariff.repository.js";
import {
  resolveTariff,
  type ResolveTariffInput,
  type ScopedPublishedResolver,
  type TariffResolver,
} from "../tariffs/tariff-resolution.js";

export type RemovalTariffTieBreak = {
  readonly winnerId: string;
  readonly candidateIds: readonly string[];
  readonly inputs: {
    readonly serviceCatalogId: string;
    readonly date: string;
    readonly scope: string | null;
    readonly vehicleCategory: string | null;
    readonly branchId: string | null;
  };
};

export type RemovalTariffTieBreakRecorder = (
  trace: RemovalTariffTieBreak,
  actorUserId?: string,
) => Promise<void> | void;

// B-LEG-M09-03b — proxy estreito: o vencedor continua sendo calculado pelo resolveTariff canônico.
// A enumeração adicional serve apenas à trilha allowlisted quando o bucket vencedor tem >=2 candidatas.
export function createRemovalTariffResolver(
  tariffRepo: Pick<TariffRepository, "findApplicable" | "list">,
  scopedResolver: ScopedPublishedResolver,
  onTieBreak: RemovalTariffTieBreakRecorder,
): TariffResolver {
  return async (input: ResolveTariffInput) => {
    const winner = await resolveTariff(tariffRepo, scopedResolver, input);
    if (!winner) return undefined;

    const scopePasses: Array<"PUBLIC_AGREEMENT" | "PRIVATE_CONTRACT" | null> =
      input.scope !== undefined ? [input.scope, null] : [null];
    const categoryPasses: Array<string | null> = input.vehicleCategory !== undefined ? [input.vehicleCategory, null] : [null];
    const branchPasses: Array<string | null> = input.branchId !== undefined ? [input.branchId, null] : [null];
    const listed = await tariffRepo.list({ tenantId: input.tenantId, isActive: true, limit: 10_000, offset: 0 });

    for (const branchId of branchPasses) {
      for (const scope of scopePasses) {
        for (const vehicleCategory of categoryPasses) {
          const publishedIds = await scopedResolver({
            tenantId: input.tenantId,
            scope,
            vehicleCategory,
            branchId,
            date: input.date,
          });
          const candidates = listed.items.filter((tariff) =>
            isApplicableCandidate(
              tariff,
              input.tenantId,
              input.serviceCatalogId,
              input.customerId,
              publishedIds,
              input.date,
            ),
          );
          if (!candidates.some((candidate) => candidate.id === winner.id)) continue;
          if (candidates.length >= 2) {
            await onTieBreak({
              winnerId: winner.id,
              candidateIds: candidates.map((candidate) => candidate.id).sort(),
              inputs: {
                serviceCatalogId: input.serviceCatalogId,
                date: input.date.toISOString(),
                scope: scope ?? null,
                vehicleCategory,
                branchId,
              },
            });
          }
          return winner;
        }
      }
    }
    return winner;
  };
}
