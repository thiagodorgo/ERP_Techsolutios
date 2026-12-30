import type { Prisma } from "@prisma/client";
import { buildLaunchFingerprint } from "../financial-titles/financial-title.installments.js";
import { maskDocument } from "./party.dto.js";
import { PartyError, type PartyActor } from "./party.types.js";

type Body = Record<string, unknown>;
const CURRENT_MASK_VERSION = 2;
type MaskablePartyData = {
  readonly document: string | null;
  readonly documents: readonly { readonly value: string | null }[];
  readonly contacts: readonly { readonly phone: string | null; readonly postalCode: string | null }[];
};

export type PartyWriteData = MaskablePartyData | {
  readonly party: MaskablePartyData;
  readonly snapshot: MaskablePartyData & {
    readonly procuracaoReference: string | null;
    readonly authorization: string | null;
  };
};

type Receipt = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly key: string;
  readonly fingerprint: string;
};

function partyWriteRequest(actor: Pick<PartyActor, "tenantId" | "userId">, operation: string, body: Body) {
  const { client_action_id: rawKey, ...payload } = body;
  if (rawKey === undefined) return { payload, receipt: undefined };
  if (typeof rawKey !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(rawKey)) {
    throw new PartyError(400, "PARTY_VALIDATION_ERROR", "client_action_id", "Chave da solicitação inválida.");
  }
  return {
    payload,
    receipt: {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      key: rawKey,
      fingerprint: buildLaunchFingerprint({ operation, payload }),
    },
  };
}

export type PartyWriteReplay = <T>(receipt: Receipt, write: () => Promise<T>) => Promise<T>;

function assertSameRequest(stored: string, receipt: Receipt): void {
  if (stored !== receipt.fingerprint) {
    throw new PartyError(409, "PARTY_ACTION_CONFLICT", "client_action_collision", "Esta solicitação já foi usada com outros dados.");
  }
}

export class MemoryPartyWriteReceipts {
  private readonly receipts = new Map<string, { fingerprint: string; result: Promise<unknown> }>();

  readonly run: PartyWriteReplay = async <T>(receipt: Receipt, write: () => Promise<T>): Promise<T> => {
    const key = JSON.stringify([receipt.tenantId, receipt.actorId, receipt.key]);
    const existing = this.receipts.get(key);
    if (existing) {
      assertSameRequest(existing.fingerprint, receipt);
      return structuredClone(await existing.result) as T;
    }
    const result = Promise.resolve().then(write);
    this.receipts.set(key, { fingerprint: receipt.fingerprint, result });
    try {
      return structuredClone(await result);
    } catch (error) {
      this.receipts.delete(key);
      throw error;
    }
  };

  reset(): void {
    this.receipts.clear();
  }
}

// The unique receipt claims the action before any business write. A racing insert waits for
// the first transaction, then observes its committed result in the subsequent SELECT.
export class PrismaPartyWriteReceipts {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  readonly run: PartyWriteReplay = async <T>(receipt: Receipt, write: () => Promise<T>): Promise<T> => {
    const { tenantId, actorId, key, fingerprint } = receipt;
    const claimed = await this.tx.$executeRaw`
      INSERT INTO party_write_receipts (tenant_id, actor_user_id, client_action_id, payload_hash)
      VALUES (${tenantId}::uuid, ${actorId}::uuid, ${key}, ${fingerprint})
      ON CONFLICT (tenant_id, actor_user_id, client_action_id) DO NOTHING
    `;
    if (claimed === 0) {
      const [stored] = await this.tx.$queryRaw<{ payload_hash: string; response: T | null }[]>`
        SELECT payload_hash, response FROM party_write_receipts
        WHERE tenant_id = ${tenantId}::uuid AND actor_user_id = ${actorId}::uuid AND client_action_id = ${key}
      `;
      if (!stored || stored.response === null) throw new Error("Incomplete party write receipt");
      assertSameRequest(stored.payload_hash, receipt);
      return stored.response;
    }

    const response = await write();
    const completed = await this.tx.$executeRaw`
      UPDATE party_write_receipts SET response = ${JSON.stringify(response)}::jsonb
      WHERE tenant_id = ${tenantId}::uuid AND actor_user_id = ${actorId}::uuid AND client_action_id = ${key} AND response IS NULL
    `;
    if (completed !== 1) throw new Error("Party write receipt could not be completed");
    return response;
  };
}

function maskLegacyDocument(value: string | null): string | null {
  // Recibos antigos contavam unidades UTF-16. O trecho omitido podia conter pares
  // substitutos, então um sufixo que ainda os contém não tem comprimento confiável.
  if (value && /[\uD800-\uDFFF]/.test(value)) return "*".repeat(Array.from(value).length);
  return maskDocument(value);
}

function maskedPartyFields(data: MaskablePartyData): MaskablePartyData {
  return {
    document: maskLegacyDocument(data.document),
    documents: data.documents.map((document) => ({ ...document, value: maskLegacyDocument(document.value) })),
    contacts: data.contacts.map((contact) => ({
      ...contact,
      phone: maskLegacyDocument(contact.phone),
      postalCode: maskLegacyDocument(contact.postalCode),
    })),
  };
}

function maskStoredResponse<T extends PartyWriteData>(data: T): T {
  if (!("party" in data)) return { ...data, ...maskedPartyFields(data) };
  return {
    ...data,
    party: { ...data.party, ...maskedPartyFields(data.party) },
    snapshot: {
      ...data.snapshot,
      ...maskedPartyFields(data.snapshot),
      procuracaoReference: maskLegacyDocument(data.snapshot.procuracaoReference),
      authorization: maskLegacyDocument(data.snapshot.authorization),
    },
  };
}

export async function replayPartyResponse<T extends PartyWriteData>(
  actor: PartyActor,
  operation: string,
  body: Body,
  run: PartyWriteReplay,
  write: (payload: Body) => Promise<(personal: boolean) => T>,
): Promise<T> {
  const { payload, receipt } = partyWriteRequest(actor, operation, body);
  const personal = actor.permissions.includes("parties:read_personal");
  if (!receipt) return (await write(payload))(personal);

  const response = await run(receipt, async () => {
    const render = await write(payload);
    return { maskVersion: CURRENT_MASK_VERSION, masked: render(false), ...(personal ? { personal: render(true) } : {}) };
  });
  if (personal && response.personal !== undefined) return response.personal;
  return response.maskVersion === CURRENT_MASK_VERSION ? response.masked : maskStoredResponse(response.masked);
}
