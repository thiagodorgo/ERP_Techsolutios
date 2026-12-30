// B-LEG-M06-06 (06b · retrato) — builder PURO do `payload.snapshot` dos dois termos do leilão, no formato EXATO
// lido por frontend/src/modules/patios/auction/auction-document.types.ts + auction-document.adapter.ts:
// - campo OBRIGATÓRIO do molde antigo (required() no adaptador) ausente/branco → recusa clara com a lista do que
//   falta (409 term_snapshot_incomplete), NUNCA branco nem inventado;
// - campo opcional (recorded() no adaptador) gravado como null → a folha deixa a célula vazia (ausência legítima);
// - toda chave que o molde lê é gravada SEMPRE (chave que não foi gravada = retrato incompleto no adaptador).
import {
  ImpoundDocumentError,
  type AuctionCommitmentDayData,
  type AuctionReleaseDayData,
  type DocumentPayload,
} from "./impound.document.types.js";

function required(missing: string[], path: string, value: string | null | undefined): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") {
    missing.push(path);
    return "";
  }
  return text;
}

function recorded(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  return text === "" ? null : text;
}

function requiredInstant(missing: string[], path: string, value: Date | null | undefined): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    missing.push(path);
    return "";
  }
  return value.toISOString();
}

function requiredTimeZone(missing: string[], value: string | null): string {
  const text = required(missing, "timeZone", value);
  if (text === "") return "";
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: text });
  } catch {
    missing.push("timeZone");
    return "";
  }
  return text;
}

function incomplete(missing: readonly string[]): ImpoundDocumentError {
  return new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "term_snapshot_incomplete",
    `Dados obrigatórios do termo do leilão ausentes no cadastro do dia: ${[...missing].join(", ")}.`);
}

function issuerSnapshot(missing: string[], issuer: AuctionReleaseDayData["issuer"] | AuctionCommitmentDayData["issuer"]) {
  return {
    legalName: required(missing, "legalName", issuer.legalName),
    matrixDocument: required(missing, "matrixDocument", issuer.matrixDocument),
    address: recorded(issuer.address),
    phone: recorded(issuer.phone),
    email: recorded(issuer.email),
    logo: issuer.logo ? { branchId: issuer.logo.branchId, attachmentId: issuer.logo.attachmentId } : null,
    timeZone: requiredTimeZone(missing, issuer.timeZone),
  };
}

/** Retrato do TERMO DE COMPROMISSO. `signedAt` é o instante da emissão (relógio do servidor). */
export function buildAuctionCommitmentSnapshot(day: AuctionCommitmentDayData, signedAt: Date): DocumentPayload {
  const missing: string[] = [];
  const snapshot = {
    ...issuerSnapshot(missing, day.issuer),
    signedAt: requiredInstant(missing, "signedAt", signedAt),
    signer: {
      name: required(missing, "signer.name", day.signer.name),
      document: required(missing, "signer.document", day.signer.document),
      street: required(missing, "signer.street", day.signer.street),
      number: recorded(day.signer.number),
      complement: recorded(day.signer.complement),
      district: recorded(day.signer.district),
      city: required(missing, "signer.city", day.signer.city),
      state: required(missing, "signer.state", day.signer.state),
    },
    byProxy: day.byProxy === true,
    vehicle: {
      brand: required(missing, "vehicle.brand", day.vehicle.brand),
      model: required(missing, "vehicle.model", day.vehicle.model),
      plate: recorded(day.vehicle.plate),
    },
    yard: {
      city: required(missing, "yard.city", day.yard.city),
      state: required(missing, "yard.state", day.yard.state),
    },
  };
  if (missing.length > 0) throw incomplete(missing);
  return snapshot;
}

/** String não vazia de um valor JSON desconhecido; o resto vira ausência legítima (null). */
export function jsonStr(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

/** Slot do retirante do party_snapshot CONGELADO da autorização de retirada; nunca o cadastro vivo. */
function readCollectorSnapshot(
  partySnapshot: unknown,
): { displayName?: unknown; documentType?: unknown; documentKey?: unknown; contacts?: unknown } | null {
  if (partySnapshot === null || typeof partySnapshot !== "object" || Array.isArray(partySnapshot)) return null;
  const value = (partySnapshot as Record<string, unknown>).collector;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as { displayName?: unknown; documentType?: unknown; documentKey?: unknown; contacts?: unknown };
}

/** Primeiro telefone vigente do retrato congelado da pessoa (contacts já filtrado por isCurrent no ato). */
function firstContactPhone(collector: { contacts?: unknown } | null): string | null {
  const contacts = collector?.contacts;
  if (!Array.isArray(contacts)) return null;
  for (const contact of contacts) {
    if (contact === null || typeof contact !== "object") continue;
    const phone = jsonStr((contact as Record<string, unknown>).phone);
    if (phone !== null) return phone;
  }
  return null;
}

/** Identidade e transporte congelados pela autorização vinculada ao ato de retirada. */
export function readAuctionReleaseAuthorization(
  partySnapshot: unknown,
  transportSnapshot: unknown,
): Pick<AuctionReleaseDayData, "retriever" | "transport"> {
  const collector = readCollectorSnapshot(partySnapshot);
  const transport = (transportSnapshot ?? {}) as Record<string, unknown>;
  return {
    retriever: {
      name: jsonStr(collector?.displayName),
      document: jsonStr(collector?.documentKey),
      foreign: collector?.documentType === "FOREIGN",
      phone: firstContactPhone(collector),
    },
    transport: {
      modality: jsonStr(transport.modality),
      plate: jsonStr(transport.plate),
      carrierName: jsonStr(transport.carrierName),
    },
  };
}

/** Retrato do TERMO DE LIBERAÇÃO. `releasedAt` é o instante do ato de retirada (nunca o relógio da reimpressão). */
export function buildAuctionReleaseSnapshot(day: AuctionReleaseDayData, releasedAt: Date): DocumentPayload {
  const missing: string[] = [];
  const snapshot = {
    ...issuerSnapshot(missing, day.issuer),
    releasedAt: requiredInstant(missing, "releasedAt", releasedAt),
    auctioneerName: required(missing, "auctioneerName", day.auctioneerName),
    retriever: {
      name: required(missing, "retriever.name", day.retriever.name),
      document: required(missing, "retriever.document", day.retriever.document),
      foreign: day.retriever.foreign === true,
      phone: recorded(day.retriever.phone),
    },
    transport: {
      modality: required(missing, "transport.modality", day.transport.modality),
      plate: recorded(day.transport.plate),
      carrierName: recorded(day.transport.carrierName),
    },
    vehicle: {
      enteredAt: requiredInstant(missing, "vehicle.enteredAt", day.vehicle.enteredAt),
      origin: recorded(day.vehicle.origin),
      drv: recorded(day.vehicle.drv),
      type: recorded(day.vehicle.type),
      plate: recorded(day.vehicle.plate),
      brand: required(missing, "vehicle.brand", day.vehicle.brand),
      model: required(missing, "vehicle.model", day.vehicle.model),
      color: recorded(day.vehicle.color),
      chassis: recorded(day.vehicle.chassis),
      renavam: recorded(day.vehicle.renavam),
      ownerName: recorded(day.vehicle.ownerName),
      ownerDocument: recorded(day.vehicle.ownerDocument),
    },
    yard: {
      street: required(missing, "yard.street", day.yard.street),
      number: recorded(day.yard.number),
      complement: recorded(day.yard.complement),
      district: recorded(day.yard.district),
      city: required(missing, "yard.city", day.yard.city),
      state: required(missing, "yard.state", day.yard.state),
    },
  };
  if (missing.length > 0) throw incomplete(missing);
  return snapshot;
}

// Duplo de teste (repositório em memória): sujeito COMPLETO e sintético do dia, para os testes que não semeiam o
// retrato explicitamente. O caminho real (Prisma) lê as tabelas e NUNCA inventa: dado obrigatório ausente recusa.
export const MEMORY_DEFAULT_COMMITMENT_DAY: AuctionCommitmentDayData = {
  issuer: {
    legalName: "Organização Memória Guarda de Veículos Ltda.",
    matrixDocument: "11222333000181",
    address: "Avenida Memória, 1000 - Centro - Cidade Memória - PR",
    phone: "(41) 3000-0000",
    email: "contato@memoria.invalid",
    logo: null,
    timeZone: "America/Sao_Paulo",
  },
  byProxy: false,
  signer: {
    name: "Arrematante Memória", document: "00011122233",
    street: "Rua Memória", number: "200", complement: null, district: "Bairro Memória",
    city: "Cidade Memória", state: "PR",
  },
  vehicle: { brand: "MARCA MEM", model: "MODELO MEM 1.0", plate: "MEM0A00" },
  yard: { city: "Cidade do Pátio Memória", state: "PR" },
};

export const MEMORY_DEFAULT_RELEASE_DAY: AuctionReleaseDayData = {
  issuer: MEMORY_DEFAULT_COMMITMENT_DAY.issuer,
  auctioneerName: "Leiloeiro Memória",
  retriever: { name: "Retirante Memória", document: "00011122233", foreign: false, phone: "41900000000" },
  transport: { modality: "TOWED", plate: "GUI0A00", carrierName: "Transportes Memória" },
  vehicle: {
    enteredAt: new Date("2026-10-01T01:30:00.000Z"), origin: "Autoridade Memória", drv: "DRV-0001",
    type: "Automóvel", plate: "MEM0A00", brand: "MARCA MEM", model: "MODELO MEM 1.0", color: "PRATA",
    chassis: "9BWZZZ000XX000000", renavam: "00000000000", ownerName: "Proprietário Memória", ownerDocument: "44555666000177",
  },
  yard: { street: "Rodovia Memória", number: "500", complement: null, district: "Distrito Memória", city: "Cidade do Pátio Memória", state: "PR" },
};
