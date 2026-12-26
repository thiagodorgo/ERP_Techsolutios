import type { NotificationActorContext } from "./impound.notifications.types.js";
import type {
  DeliverySummary,
  LetterAddress,
  NotificationDispatch,
  NotificationLetter,
} from "./impound.notification-dispatch.types.js";

const CHANNEL_LABELS: Record<string, string> = {
  POSTAL: "Postal",
  SNE: "Sistema Nacional de Notificações Eletrônicas",
  EDICT: "Edital",
  IN_PERSON: "Pessoalmente",
  PHONE_MESSAGE: "Telefone ou mensagem",
};
const RESULT_LABELS: Record<string, string> = {
  DELIVERED: "Entregue",
  REFUSED: "Recusado",
  ABSENT: "Ausente",
  WRONG_ADDRESS: "Endereço errado",
  OTHER: "Outro",
};
const ROLE_LABELS: Record<string, string> = {
  OWNER: "Proprietário",
  BUYER: "Comprador",
  DRIVER: "Condutor",
  ATTORNEY: "Procurador",
  PAYER: "Pagador",
};

function maskedAr(
  value: string | undefined,
  canNotify: boolean,
): string | null {
  if (!value) return null;
  if (canNotify) return value;
  return `${"*".repeat(Math.max(0, value.length - 4))}${value.slice(-4)}`;
}
export function toNotificationDispatchDto(
  row: NotificationDispatch,
  actor: Pick<NotificationActorContext, "permissions">,
) {
  const canNotify = actor.permissions.includes("impound:notify");
  return {
    id: row.id,
    sequence: row.sequence,
    channel: row.channel,
    channelLabel: CHANNEL_LABELS[row.channel] ?? row.channel,
    recipient:
      row.recipientPartyId || row.recipientLabel
        ? {
            role: row.recipientRole ?? null,
            roleLabel: row.recipientRole
              ? (ROLE_LABELS[row.recipientRole] ?? row.recipientRole)
              : null,
            label: row.recipientLabel ?? null,
            hasAddress: Boolean(row.recipientContactId),
            addressIsCurrent: row.addressIsCurrent ?? false,
          }
        : null,
    arNumber: maskedAr(row.arNumber, canNotify),
    sentAt: row.sentAt.toISOString(),
    returnedAt: row.returnedAt?.toISOString() ?? null,
    result: row.result ?? null,
    resultLabel: row.result ? (RESULT_LABELS[row.result] ?? row.result) : null,
    resultNote: row.resultNote ?? null,
    voidedAt: row.voidedAt?.toISOString() ?? null,
    voidReason: row.voidReason ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
export function toDeliverySummaryDto(value: DeliverySummary) {
  return {
    dispatchCount: value.dispatchCount,
    openDispatches: value.openDispatches,
    firstSentAt: value.firstSentAt?.toISOString() ?? null,
    lastSentAt: value.lastSentAt?.toISOString() ?? null,
    lastReturnedAt: value.lastReturnedAt?.toISOString() ?? null,
    lastResult: value.lastResult ?? null,
    lastResultLabel: value.lastResult
      ? (RESULT_LABELS[value.lastResult] ?? value.lastResult)
      : null,
    returnedUndelivered: value.returnedUndelivered,
    detailed: value.detailed,
  };
}
// B-LEG-M08-05 (E4.21, E4.22 A4/A6, R2.1) — allowlist EXPLÍCITA da carta: só as chaves abaixo saem, copiadas uma a
// uma (nunca o objeto do serviço). Sem ids de pessoa, papel ou contato, sem tenant_id, sem token, caminho, bucket,
// chave de storage, base64 ou binário (§2.8). O comprador não tem telefone (o molde não imprime Fone na p.2).
function letterAddressDto(address: LetterAddress | null) {
  return address
    ? {
        street: address.street,
        number: address.number ?? null,
        complement: address.complement ?? null,
        neighborhood: address.neighborhood ?? null,
        city: address.city ?? null,
        state: address.state ?? null,
        postalCode: address.postalCode ?? null,
      }
    : null;
}
export function toNotificationLetterDto(letter: NotificationLetter) {
  return {
    data: {
      deliveryMode: "MANUAL",
      source: letter.source,
      restricted: letter.restricted,
      // ausente fora do modo restrito: `undefined` não sai no JSON.
      restrictedReason: letter.restrictedReason,
      recipient: {
        roleLabel: letter.recipient.roleLabel ?? null,
        label: letter.recipient.label,
        hasAddress: letter.recipient.hasAddress,
        name: letter.recipient.name,
        address: letterAddressDto(letter.recipient.address),
        documentType: letter.recipient.documentType,
        documentNumber: letter.recipient.documentNumber,
        phone: letter.recipient.phone,
      },
      buyer: letter.buyer
        ? {
            roleLabel: letter.buyer.roleLabel ?? null,
            name: letter.buyer.name,
            address: letterAddressDto(letter.buyer.address),
            documentType: letter.buyer.documentType,
            documentNumber: letter.buyer.documentNumber,
          }
        : null,
      issuer: {
        organizationName: letter.issuer.organizationName,
        branchCity: letter.issuer.branchCity,
        branchAddress: letter.issuer.branchAddress,
        branchPhone: letter.issuer.branchPhone,
        branchEmail: letter.issuer.branchEmail,
        footer: {
          address: letter.issuer.footer.address,
          phone: letter.issuer.footer.phone,
          email: letter.issuer.footer.email,
        },
      },
      marks: {
        primaryLogoAvailable: letter.marks.primaryLogoAvailable,
        authoritySeal: letter.marks.authoritySeal,
      },
    },
  };
}
