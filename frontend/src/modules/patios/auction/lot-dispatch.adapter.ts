import type { AuctioneerOption, LotDispatch, LotDispatchActions, LotDispatchAttempt, LotDispatchStatus } from "./lot-dispatch.types";

type RawRecord = Record<string, unknown>;

const STATUSES: readonly LotDispatchStatus[] = ["PREPARING", "READY", "SENDING", "SENT", "EXPIRED", "CONFIRMED", "FAILED", "SUPERSEDED"];

const record = (value: unknown): RawRecord => (value && typeof value === "object" && !Array.isArray(value) ? (value as RawRecord) : {});
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const list = (response: unknown, key: string): readonly unknown[] => {
  const items = record(response)[key];
  // Resposta fora do contrato é falha de leitura, nunca lista vazia.
  if (!Array.isArray(items)) throw new Error(`Resposta sem a lista "${key}".`);
  return items;
};

function adaptAttempts(value: unknown): readonly LotDispatchAttempt[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): LotDispatchAttempt[] => {
    const attempt = record(entry);
    const number = attempt.attemptNo;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 1) return [];
    return [{
      number,
      status: text(attempt.status),
      date: text(attempt.completedAt) ?? text(attempt.startedAt) ?? text(attempt.createdAt),
    }];
  });
}

export function lotDispatchAttemptLabel(status: string | null): string {
  switch (status) {
    case "PENDING": return "Aguardando conclusão";
    case "SENT": return "E-mail enviado";
    case "FAILED": return "Falha no envio";
    default: return "Situação indisponível";
  }
}

export function adaptLotDispatchList(response: unknown): readonly LotDispatch[] {
  return list(response, "items").flatMap((entry): LotDispatch[] => {
    const raw = record(entry);
    const id = text(raw.id);
    if (!id) return [];
    const status = STATUSES.find((known) => known === raw.status) ?? "UNKNOWN";
    const attempts = Array.isArray(raw.attempts) ? raw.attempts.map(record) : [];
    const lastSent = [...attempts].reverse().find((attempt) => attempt.status === "SENT" && text(attempt.completedAt));
    const missingPhotos = raw.lotsWithoutPhotos;
    const lotNumbers = Array.isArray(missingPhotos) && missingPhotos.every((lot) => typeof lot === "string" && /^\d{1,20}$/.test(lot))
      ? missingPhotos : null;
    const vehicles = Array.isArray(raw.vehiclesWithoutPhotos) ? raw.vehiclesWithoutPhotos.map(record) : null;
    return [
      {
        id,
        auctioneerId: text(raw.auctioneerId) ?? "",
        recipientEmail: text(raw.recipientEmail),
        status,
        itemCount: typeof raw.itemCount === "number" ? raw.itemCount : null,
        createdAt: text(raw.createdAt),
        updatedAt: text(raw.updatedAt),
        lastSentAt: text(lastSent?.completedAt),
        downloadedAt: text(raw.downloadedAt),
        confirmedAt: text(raw.confirmedAt),
        lotsWithoutPhotos: lotNumbers,
        vehiclesWithoutPhotos: lotNumbers && vehicles && vehicles.length === lotNumbers.length
          && vehicles.every((vehicle, index) => vehicle.lotNumber === lotNumbers[index])
          ? vehicles.map((vehicle, index) => ({ lotNumber: lotNumbers[index], plate: text(vehicle.plate), model: text(vehicle.model) }))
          : null,
        attempts: adaptAttempts(raw.attempts),
        prepareError: text(raw.prepareError),
      },
    ];
  });
}

export function adaptAuctioneerOptions(response: unknown): readonly AuctioneerOption[] {
  return list(response, "data").flatMap((entry): AuctioneerOption[] => {
    const raw = record(entry);
    const id = text(raw.id);
    const name = text(raw.name);
    if (!id || !name) return [];
    return [{ id, name, registrationNumber: text(raw.registrationNumber), active: raw.status === "ACTIVE", email: "email" in raw ? text(raw.email) : undefined }];
  });
}

/**
 * Um leilão tem no máximo um envio ativo. Envios que falharam ou foram substituídos ficam no histórico;
 * a falha no e-mail ainda tem pacote e pode ser reenviada, a falha ao montar não tem.
 */
export function lotDispatchActions(dispatches: readonly LotDispatch[]): LotDispatchActions {
  const active = dispatches.find((item) => item.status !== "FAILED" && item.status !== "SUPERSEDED") ?? null;
  const current = active ?? dispatches.find((item) => item.status === "FAILED") ?? null;
  return {
    current,
    canPrepare: active === null,
    canSend: current?.status === "READY",
    canResend: current?.status === "SENT" || current?.status === "EXPIRED" || current?.status === "CONFIRMED"
      || (current?.status === "FAILED" && !current.prepareError),
  };
}

/** Enquanto o servidor trabalha (montando ou enviando), a tela confere a situação com mais frequência. */
export function isLotDispatchWorking(dispatches: readonly LotDispatch[]): boolean {
  return dispatches.some((item) => item.status === "PREPARING" || item.status === "SENDING");
}

type ChipTone = "success" | "warning" | "danger" | "info" | "pending";

export function lotDispatchStatusView(item: LotDispatch): { readonly label: string; readonly tone: ChipTone; readonly note: string } {
  switch (item.status) {
    case "PREPARING":
      return { label: "Montando o pacote", tone: "pending", note: "O sistema está juntando os dados e as fotos dos veículos. Nada foi enviado ainda." };
    case "READY":
      return { label: "Pronto para enviar", tone: "warning", note: "O pacote está pronto. Nada foi enviado ainda." };
    case "SENDING":
      return { label: "Envio em andamento", tone: "pending", note: "O e-mail está na fila. A situação só muda para Enviado quando o envio for aceito." };
    case "SENT":
      return { label: "Enviado", tone: "info", note: "O e-mail saiu. Falta o leiloeiro confirmar o recebimento pelo link." };
    case "EXPIRED":
      return { label: "Prazo vencido", tone: "warning", note: "O prazo para o leiloeiro confirmar o recebimento venceu." };
    case "CONFIRMED":
      return { label: "Recebimento confirmado", tone: "success", note: "O leiloeiro confirmou o recebimento pelo link do e-mail." };
    case "SUPERSEDED":
      return { label: "Substituído", tone: "info", note: "Outro pacote substituiu este lote." };
    case "FAILED":
      if (item.prepareError === "lot_prepare_scope_changed") {
        return { label: "Falha ao montar", tone: "danger", note: "Quem montou este lote não acompanha mais todos os veículos dele. Quem acompanha todos precisa montar de novo." };
      }
      return item.prepareError
        ? { label: "Falha ao montar", tone: "danger", note: "Não foi possível montar o pacote e nada foi enviado. Monte o lote de novo." }
        : { label: "Falha no envio", tone: "danger", note: "O e-mail não saiu e os links dele não valem. Reenvie, ou monte outro lote se algum veículo saiu." };
    default:
      return { label: "Situação não reconhecida", tone: "pending", note: "Atualize a página. Se continuar assim, avise o suporte." };
  }
}

/** Recusas em que a pessoa corrige na própria janela; nas demais a janela fecha e a lista é relida. */
export function isAuctioneerChoiceRefusal(reason: string | null): boolean {
  return reason === "auctioneer_not_found" || reason === "auctioneer_email_missing";
}

export function lotDispatchErrorMessage(reason: string | null, status: number | null, current: LotDispatch | null = null): string {
  switch (reason) {
    case "lot_dispatch_package_outdated":
      return current?.status === "FAILED"
        ? "O lote não foi reenviado: um veículo saiu dele depois que o pacote foi montado. Monte outro lote com os veículos que restaram."
        : "O lote não foi reenviado: um veículo saiu dele depois que o pacote foi montado. O leiloeiro ainda tem a lista antiga; avise-o do veículo que saiu.";
    case "lot_mail_provider_unavailable":
      return "O envio de e-mail ao leiloeiro ainda não está ligado no sistema. Nada foi enviado e o pacote continua guardado.";
    case "lot_dispatch_already_exists":
      return "Este leilão já tem um lote montado ou enviado. Se ele não aparece na lista, pode ter veículo de um pátio que você não acompanha.";
    case "lot_dispatch_not_ready":
      return "O pacote ainda não está pronto. Nada foi enviado.";
    case "lot_without_vehicles":
      return "Este leilão não tem veículo disponível para o lote. Inclua os veículos e monte de novo.";
    case "auctioneer_not_found":
      return "Este leiloeiro não está mais disponível. Escolha outro.";
    case "auctioneer_email_missing":
      return "Este leiloeiro está sem e-mail no cadastro. Escolha outro ou peça a correção do cadastro.";
    case "lot_dispatch_not_found":
      return "Este lote não está disponível para você: pode ter veículo de um pátio que você não acompanha.";
    case "event_not_found":
      return "Este leilão não está mais disponível para você. Atualize a página.";
    default:
      if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
      if (status === 403) return "Você não tem permissão para enviar lotes ao leiloeiro. Nada foi alterado.";
      if (status !== null && status >= 400 && status < 500) return "O servidor recusou o pedido. Confira a situação atual do lote.";
      return "Não foi possível confirmar se o pedido foi concluído. Confira a situação do lote antes de tentar de novo.";
  }
}
