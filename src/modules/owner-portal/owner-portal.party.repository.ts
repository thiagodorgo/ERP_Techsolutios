import { isDeepStrictEqual } from "node:util";
import type { PartyRepository } from "../parties/party.repository.js";
import type { ProcessPartyRoleRepository } from "../parties/process-party.repository.js";
import type { AppendPortalAccessLogInput } from "../portal-shared/portal-access-log.types.js";
import type {
  OwnerPortalPartyRepository,
  OwnerPortalPayer,
  OwnerPortalPayerWriteResult,
  RecordOwnerPortalPayer,
} from "./owner-portal.party.types.js";

type PayerRepositories = {
  readonly parties: Pick<PartyRepository, "create">;
  readonly findPartyId: (tenantId: string, payer: OwnerPortalPayer) => Promise<string | undefined>;
  readonly roles: Pick<ProcessPartyRoleRepository, "findActiveByRole" | "create">;
  readonly appendAudit: (input: AppendPortalAccessLogInput) => Promise<void>;
};

// O chamador resolve e serializa o processo antes de consultar seu PAYER.
export async function recordPayerForProcess(
  { tenantId, processId, payer, ipHash, userAgent }: RecordOwnerPortalPayer,
  { parties, findPartyId, roles, appendAudit }: PayerRepositories,
): Promise<OwnerPortalPayerWriteResult> {
  const active = await roles.findActiveByRole(tenantId, processId, "PAYER");
  if (active.length > 0) {
    const snapshot = active[0]?.snapshot;
    const same = active.length === 1 && snapshot?.displayName === payer.displayName
      && snapshot.documentType === payer.documentType
      && snapshot.documentKey === payer.documentKey
      && isDeepStrictEqual(snapshot.contacts, [payer.contact]);
    return same ? "received" : "refused";
  }

  const contacts = [payer.contact];
  const knownPartyId = await findPartyId(tenantId, payer);
  const partyId = knownPartyId ?? (await parties.create({
    tenantId,
    kind: payer.documentType === "CPF" ? "PERSON" : "COMPANY",
    displayName: payer.displayName,
    documentType: payer.documentType,
    documentKey: payer.documentKey,
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts,
    kinds: [],
  })).id;

  const occurredAt = new Date();
  await roles.create({
    tenantId,
    processId,
    partyId,
    role: "PAYER",
    source: "portal",
    snapshot: {
      displayName: payer.displayName,
      documentType: payer.documentType,
      documentKey: payer.documentKey,
      documents: [],
      contacts,
      recordedAt: occurredAt.toISOString(),
    },
  });
  await appendAudit({
    tenantId,
    portal: "OWNER",
    action: "PAYER_RECORDED",
    outcome: "AUTHORIZED",
    processId,
    ipHash,
    userAgent,
    occurredAt,
  });
  return "received";
}

export class InMemoryOwnerPortalPartyRepository implements OwnerPortalPartyRepository {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly processExists: (tenantId: string, processId: string) => Promise<boolean>,
    private readonly repositories: Omit<PayerRepositories, "findPartyId" | "parties"> & {
      readonly parties: Pick<PartyRepository, "list" | "create">;
    },
  ) {}

  record(input: RecordOwnerPortalPayer): Promise<OwnerPortalPayerWriteResult> {
    const write = this.pending.then(async (): Promise<OwnerPortalPayerWriteResult> => {
      if (!await this.processExists(input.tenantId, input.processId)) return "refused";
      return recordPayerForProcess(input, {
        ...this.repositories,
        findPartyId: async (tenantId, payer) => {
          const known = await this.repositories.parties.list({ tenantId, documentKey: payer.documentKey });
          return known.find((entry) => entry.documentType === payer.documentType)?.id;
        },
      });
    });
    this.pending = write.catch(() => undefined);
    return write;
  }
}
