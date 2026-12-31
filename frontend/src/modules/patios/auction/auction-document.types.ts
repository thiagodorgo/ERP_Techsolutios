// B-LEG-M06-06 (06b) — os dois impressos do leilão (compromisso e liberação). Tudo sai do RETRATO gravado no ato, na
// versão exata que ficou presa a ele: nada é relido do cadastro de hoje.

export type AuctionTermKind = "commitment" | "release";

/** Mesmo piso do GET documental: leitura do processo, dados pessoais e valor da venda. */
export const AUCTION_TERM_PERMISSIONS = ["impound:read", "parties:read_personal", "reports:money:read"] as const;

/** O documento preso ao ato. A versão é obrigatória: sem ela não há o que reimprimir. */
export type AuctionDocumentRef = {
  readonly kind: AuctionTermKind;
  readonly processId: string;
  readonly documentId: string;
  readonly version: number;
};

/** O emitente do timbre, no instante do ato. Razão social e CNPJ são os da MATRIZ (decisão do dono), não os da filial. */
export type AuctionTermIssuer = {
  readonly legalName: string;
  readonly matrixDocument: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly logo: { readonly branchId: string; readonly attachmentId: string } | null;
  /** Fuso do pátio: a data e a hora do papel são as do lugar do ato. */
  readonly timeZone: string;
};

export type AuctionTermAddress = {
  readonly street: string;
  readonly number: string;
  readonly complement: string;
  readonly district: string;
  readonly city: string;
  readonly state: string;
};

export type AuctionCommitmentSnapshot = AuctionTermIssuer & {
  readonly signedAt: string;
  /** Quem assina: o arrematante ou, quando `byProxy`, o procurador dele. */
  readonly signer: AuctionTermAddress & { readonly name: string; readonly document: string };
  readonly byProxy: boolean;
  readonly vehicle: { readonly brand: string; readonly model: string; readonly plate: string };
  readonly yard: { readonly city: string; readonly state: string };
};

export type AuctionReleaseSnapshot = AuctionTermIssuer & {
  readonly releasedAt: string;
  readonly auctioneerName: string;
  readonly retriever: { readonly name: string; readonly document: string; readonly foreign: boolean; readonly phone: string };
  readonly transport: { readonly modality: string; readonly plate: string; readonly carrierName: string };
  readonly vehicle: {
    readonly enteredAt: string;
    readonly origin: string;
    readonly drv: string;
    readonly type: string;
    readonly plate: string;
    readonly brand: string;
    readonly model: string;
    readonly color: string;
    readonly chassis: string;
    readonly renavam: string;
    readonly ownerName: string;
    readonly ownerDocument: string;
  };
  readonly yard: AuctionTermAddress;
};

type AuctionTermBase = { readonly documentId: string; readonly version: number; readonly issuedAt: string };

export type AuctionCommitmentTerm = AuctionTermBase & { readonly kind: "commitment"; readonly snapshot: AuctionCommitmentSnapshot };
export type AuctionReleaseTerm = AuctionTermBase & { readonly kind: "release"; readonly snapshot: AuctionReleaseSnapshot };
export type AuctionTerm = AuctionCommitmentTerm | AuctionReleaseTerm;

/** `without_snapshot`: a versão existe, mas foi gravada sem os dados que o impresso exige. Não se completa com cadastro. */
export type AuctionTermReading = { readonly status: "ready"; readonly term: AuctionTerm } | { readonly status: "without_snapshot" };
