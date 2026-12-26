import type { AuthorityCredentialItem } from "./authority-credentials.types";

export type AuthorityCredentialAction = "resendLink" | "sendPasswordLink" | "suspend" | "reactivate" | "revoke" | "photoUpload";

/** Situação do acesso como a tela a mostra. O servidor só devolve a validade do link que ainda está em aberto. */
export type AuthorityCredentialAccess = "awaiting" | "sent" | "expired" | "created";

export function credentialAccess(item: Pick<AuthorityCredentialItem, "accessStatus" | "accessLinkExpiresAt">, now = Date.now()): AuthorityCredentialAccess {
  if (item.accessStatus === "PASSWORD_SET") return "created";
  if (item.accessStatus === "AWAITING_SEND") return "awaiting";
  return item.accessLinkExpiresAt && Date.parse(item.accessLinkExpiresAt) > now ? "sent" : "expired";
}

/** Sem e-mail gravado não há para onde mandar o link: nenhuma das duas ações de envio aparece. */
export function availableCredentialActions(item: Pick<AuthorityCredentialItem, "status" | "accessStatus" | "agentEmail">): readonly AuthorityCredentialAction[] {
  if (item.status === "ACTIVE") {
    const send: AuthorityCredentialAction[] = item.agentEmail ? [item.accessStatus === "PASSWORD_SET" ? "sendPasswordLink" : "resendLink"] : [];
    return [...send, "suspend", "revoke", "photoUpload"];
  }
  if (item.status === "SUSPENDED") return ["reactivate", "revoke", "photoUpload"];
  return [];
}
