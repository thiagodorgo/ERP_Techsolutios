import type { ProviderAssignmentContext } from "./provider-assignments.repository.js";

export type ProviderResolutionInput = ProviderAssignmentContext & {
  readonly tenantId: string;
  readonly yardId: string | null;
};

type Connection = {
  readonly id: string;
  readonly provider: string;
  readonly status: string;
};

export interface ProviderResolverReader {
  isYardActive(yardId: string): Promise<boolean>;
  findAssignedConnection(yardId: string): Promise<Connection | null>;
  findDefaultConnection(): Promise<Connection | null>;
  hasReadableCredential(connectionId: string): Promise<boolean>;
}

export type ProviderResolutionFailure =
  | "yard_required" | "yard_provider_not_active" | "provider_not_configured"
  | "adapter_unavailable" | "credential_unreadable";

export class ProviderResolutionError extends Error {
  readonly status = 422;

  constructor(readonly code: ProviderResolutionFailure) {
    super(code);
  }
}

function fail(code: ProviderResolutionFailure): never {
  throw new ProviderResolutionError(code);
}

export async function resolveProviderForYard(
  reader: ProviderResolverReader,
  { yardId, environment }: ProviderResolutionInput,
  hasAdapter: (provider: string) => boolean,
) {
  if (!yardId || !(await reader.isYardActive(yardId))) fail("yard_required");

  const assigned = await reader.findAssignedConnection(yardId);
  const connection = assigned ?? await reader.findDefaultConnection();
  if (!connection || connection.status !== "active") {
    fail(assigned ? "yard_provider_not_active" : "provider_not_configured");
  }
  if (!hasAdapter(connection.provider)) fail("adapter_unavailable");
  if (!(await reader.hasReadableCredential(connection.id))) fail("credential_unreadable");

  return {
    connectionId: connection.id,
    provider: connection.provider,
    environment,
    source: assigned ? "yard" : "organization_default",
  } as const;
}
