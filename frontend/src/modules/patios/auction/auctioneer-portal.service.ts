import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";

export type AuctioneerPortalAccess = {
  readonly enabled: boolean;
  readonly entryUrl: string | null;
  readonly key: { readonly createdAt: string; readonly expiresAt: string; readonly expired: boolean } | null;
  readonly accesses: readonly { readonly label: string; readonly occurredAt: string }[];
};

export const PORTAL_VALIDITY_DAYS = [30, 90, 180] as const;

const path = (auctioneerId: string, suffix = "") => `/letter-cadastros/auctioneers/${encodeURIComponent(auctioneerId)}/portal-access${suffix}`;

type Dto = {
  readonly data: {
    readonly enabled: boolean;
    readonly entryUrl: string | null;
    readonly key: { readonly createdAt: string; readonly expiresAt: string; readonly status: "ACTIVE" | "EXPIRED" } | null;
    readonly accesses: readonly { readonly action: string; readonly outcome: string; readonly occurredAt: string }[];
  };
};

const ACCESS_LABELS: Readonly<Record<string, string>> = {
  ENTER: "Entrou no portal",
  DOWNLOAD: "Baixou um pacote",
  CONFIRM: "Confirmou o recebimento",
};

export async function readAuctioneerPortal(context: AuctionApiContext, auctioneerId: string): Promise<AuctioneerPortalAccess> {
  if (isMockMode()) return { enabled: false, entryUrl: null, key: null, accesses: [] };
  const { data } = await apiRequest<Dto>(path(auctioneerId), context);
  return {
    enabled: data.enabled === true,
    entryUrl: data.entryUrl ?? null,
    key: data.key ? { createdAt: data.key.createdAt, expiresAt: data.key.expiresAt, expired: data.key.status !== "ACTIVE" } : null,
    accesses: data.accesses.map((access) => ({
      label: access.outcome === "DENIED" ? "Tentativa recusada" : ACCESS_LABELS[access.action] ?? "Acesso",
      occurredAt: access.occurredAt,
    })),
  };
}

/** Devolve a chave uma única vez: ela não volta em nenhuma leitura. */
export async function issueAuctioneerPortalKey(context: AuctionApiContext, auctioneerId: string, validDays: number): Promise<string> {
  const { data } = await apiRequest<{ readonly data: { readonly accessKey: string } }>(path(auctioneerId), { ...context, method: "POST", body: { valid_days: validDays } });
  return data.accessKey;
}

export async function revokeAuctioneerPortalKey(context: AuctionApiContext, auctioneerId: string, reason: string): Promise<void> {
  await apiRequest<unknown>(path(auctioneerId, "/revoke"), { ...context, method: "POST", body: { reason } });
}
