import { termoDate } from "../processes/components/documents/termoTexto";
import { TRANSPORT_LABELS } from "./auction-pickups.adapter";
import type {
  AuctionCommitmentSnapshot,
  AuctionDocumentRef,
  AuctionReleaseSnapshot,
  AuctionTermAddress,
  AuctionTermIssuer,
  AuctionTermKind,
  AuctionTermReading,
} from "./auction-document.types";

// B-LEG-M06-06 (06b) — leitura estrita do retrato. Campo que o molde exige e não foi gravado → o documento não imprime
// ("sem retrato"); campo gravado como ausente (null) sai vazio no lugar dele, como no molde antigo. Nada é inventado.

export const AUCTION_DOCUMENT_TYPES: Record<AuctionTermKind, string> = {
  commitment: "AUCTION_COMMITMENT_TERM",
  release: "AUCTION_RELEASE_TERM",
};

export const AUCTION_TERM_LABELS: Record<AuctionTermKind, string> = {
  commitment: "Termo de compromisso",
  release: "Termo de liberação de veículo leiloado",
};

class IncompleteSnapshot extends Error {}

type Raw = Record<string, unknown>;

function record(value: unknown): Raw {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new IncompleteSnapshot();
  return value as Raw;
}

function required(source: Raw, key: string): string {
  const value = source[key];
  if (typeof value !== "string" || value.trim() === "") throw new IncompleteSnapshot();
  return value.trim();
}

/** Gravado como ausente (null ou vazio) → "". Chave que não foi gravada → retrato incompleto. */
function recorded(source: Raw, key: string): string {
  const value = source[key];
  if (value === null) return "";
  if (typeof value !== "string") throw new IncompleteSnapshot();
  return value.trim();
}

function flag(source: Raw, key: string): boolean {
  const value = source[key];
  if (typeof value !== "boolean") throw new IncompleteSnapshot();
  return value;
}

function instant(source: Raw, key: string): string {
  const value = required(source, key);
  if (Number.isNaN(Date.parse(value))) throw new IncompleteSnapshot();
  return value;
}

function timeZone(source: Raw): string {
  const value = required(source, "timeZone");
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: value });
  } catch {
    throw new IncompleteSnapshot();
  }
  return value;
}

function address(source: Raw): AuctionTermAddress {
  return {
    street: required(source, "street"),
    number: recorded(source, "number"),
    complement: recorded(source, "complement"),
    district: recorded(source, "district"),
    city: required(source, "city"),
    state: required(source, "state"),
  };
}

function issuer(source: Raw): AuctionTermIssuer {
  const logo = source.logo === null ? null : record(source.logo);
  return {
    legalName: required(source, "legalName"),
    matrixDocument: required(source, "matrixDocument"),
    address: recorded(source, "address"),
    phone: recorded(source, "phone"),
    email: recorded(source, "email"),
    logo: logo ? { branchId: required(logo, "branchId"), attachmentId: required(logo, "attachmentId") } : null,
    timeZone: timeZone(source),
  };
}

function commitmentSnapshot(source: Raw): AuctionCommitmentSnapshot {
  const signer = record(source.signer);
  const vehicle = record(source.vehicle);
  const yard = record(source.yard);
  return {
    ...issuer(source),
    signedAt: instant(source, "signedAt"),
    signer: { name: required(signer, "name"), document: required(signer, "document"), ...address(signer) },
    byProxy: flag(source, "byProxy"),
    vehicle: { brand: required(vehicle, "brand"), model: required(vehicle, "model"), plate: recorded(vehicle, "plate") },
    yard: { city: required(yard, "city"), state: required(yard, "state") },
  };
}

function releaseSnapshot(source: Raw): AuctionReleaseSnapshot {
  const retriever = record(source.retriever);
  const transport = record(source.transport);
  const vehicle = record(source.vehicle);
  return {
    ...issuer(source),
    releasedAt: instant(source, "releasedAt"),
    auctioneerName: required(source, "auctioneerName"),
    retriever: {
      name: required(retriever, "name"),
      document: required(retriever, "document"),
      foreign: flag(retriever, "foreign"),
      phone: recorded(retriever, "phone"),
    },
    transport: {
      modality: required(transport, "modality"),
      plate: recorded(transport, "plate"),
      carrierName: recorded(transport, "carrierName"),
    },
    vehicle: {
      enteredAt: instant(vehicle, "enteredAt"),
      origin: recorded(vehicle, "origin"),
      drv: recorded(vehicle, "drv"),
      type: recorded(vehicle, "type"),
      plate: recorded(vehicle, "plate"),
      brand: required(vehicle, "brand"),
      model: required(vehicle, "model"),
      color: recorded(vehicle, "color"),
      chassis: recorded(vehicle, "chassis"),
      renavam: recorded(vehicle, "renavam"),
      ownerName: recorded(vehicle, "ownerName"),
      ownerDocument: recorded(vehicle, "ownerDocument"),
    },
    yard: address(record(source.yard)),
  };
}

/** `null` → a resposta não é o documento pedido (outro documento, outra versão ou outro tipo). */
export function adaptAuctionTerm(response: unknown, ref: AuctionDocumentRef): AuctionTermReading | null {
  const data = (response as { data?: Raw } | null)?.data;
  if (!data || typeof data !== "object") return null;
  if (data.documentType !== AUCTION_DOCUMENT_TYPES[ref.kind]) return null;
  if (data.processId !== ref.processId || data.documentId !== ref.documentId || data.version !== ref.version) return null;
  if (typeof data.issuedAt !== "string") return null;
  const base = { documentId: ref.documentId, version: ref.version, issuedAt: data.issuedAt };
  try {
    const source = record(record(data.payload).snapshot);
    return {
      status: "ready",
      term: ref.kind === "commitment"
        ? { ...base, kind: "commitment", snapshot: commitmentSnapshot(source) }
        : { ...base, kind: "release", snapshot: releaseSnapshot(source) },
    };
  } catch (error) {
    if (error instanceof IncompleteSnapshot) return { status: "without_snapshot" };
    throw error;
  }
}

export function transportLabel(modality: string): string {
  return TRANSPORT_LABELS[modality] ?? "Não informado";
}

/** "28/12/2026" no fuso do pátio. */
export function termDay(value: string, zone: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: zone, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(value));
}

/** "14:05" no fuso do pátio. */
export function termHour(value: string, zone: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
}

/** "28 de dezembro de 2026"; no primeiro dia do mês, "1º de janeiro de 2027". */
export function termLongDate(value: string, zone: string): string {
  return termoDate(new Intl.DateTimeFormat("pt-BR", { timeZone: zone, day: "numeric", month: "long", year: "numeric" }).format(new Date(value)));
}

/** Endereço no formato do molde: `rua, número - complemento` (a parte ausente sai com o separador dela). */
export function termStreet({ street, number, complement }: AuctionTermAddress): string {
  return [[street, number].filter(Boolean).join(", "), complement].filter(Boolean).join(" - ");
}
