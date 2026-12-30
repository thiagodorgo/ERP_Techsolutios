// B-LEG-M06-LOTE-ENVIO (F6) — contratos da tela "Envio ao leiloeiro". Espelham as 4 rotas de
// `/auction-events/:id/lot-dispatches` e a lista de leiloeiros do cadastro.

/** As situações que o servidor grava. Valor novo vira "UNKNOWN": a tela não adivinha nem oferece ação. */
export type LotDispatchStatus = "PREPARING" | "READY" | "SENDING" | "SENT" | "EXPIRED" | "CONFIRMED" | "FAILED" | "SUPERSEDED" | "UNKNOWN";

export type LotDispatchAttempt = {
  readonly number: number;
  readonly status: string | null;
  readonly date: string | null;
};

export type LotDispatch = {
  readonly id: string;
  readonly auctioneerId: string;
  readonly recipientEmail: string | null;
  readonly status: LotDispatchStatus;
  readonly itemCount: number | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly lastSentAt: string | null;
  readonly downloadedAt: string | null;
  readonly confirmedAt: string | null;
  readonly lotsWithoutPhotos: readonly string[] | null;
  readonly vehiclesWithoutPhotos?: readonly {
    readonly lotNumber: string;
    readonly plate: string | null;
    readonly model: string | null;
  }[] | null;
  readonly attempts: readonly LotDispatchAttempt[];
  /** Presente só quando a falha foi ao montar o pacote (não há pacote para enviar). */
  readonly prepareError: string | null;
};

/** `email`: undefined = o servidor não informa a quem não edita o cadastro; null = leiloeiro sem e-mail. */
export type AuctioneerOption = {
  readonly id: string;
  readonly name: string;
  readonly registrationNumber: string | null;
  readonly active: boolean;
  readonly email: string | null | undefined;
};

/** O que cabe fazer agora com o envio deste leilão (a permissão é conferida à parte, e o servidor decide). */
export type LotDispatchActions = {
  readonly current: LotDispatch | null;
  readonly canPrepare: boolean;
  readonly canSend: boolean;
  readonly canResend: boolean;
};
