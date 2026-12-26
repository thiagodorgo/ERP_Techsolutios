export type AuthorityAccessLinkMessage = {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
};

export interface AuthorityAccessLinkDelivery {
  isAvailable(): boolean;
  send(message: AuthorityAccessLinkMessage): Promise<void>;
}

// A integração efetiva de e-mail é feita em outro bloco; não anunciar um envio inexistente.
export function createDefaultAuthorityAccessLinkDelivery(): AuthorityAccessLinkDelivery {
  return {
    isAvailable: () => false,
    async send(): Promise<void> {
      throw new Error("Authority access link delivery is unavailable.");
    },
  };
}

export function buildAuthorityAccessLinkMessage(input: {
  readonly agentName: string | null;
  readonly authorityName: string;
  readonly username: string;
  readonly link: string;
  readonly expiresAt: Date;
}): Pick<AuthorityAccessLinkMessage, "subject" | "text"> {
  const greeting = input.agentName ? `Olá, ${input.agentName}.` : "Olá.";
  return {
    subject: "Portal da autoridade: crie sua senha",
    text: [
      greeting,
      `Órgão: ${input.authorityName}`,
      `Usuário: ${input.username}`,
      `Crie sua senha neste link: ${input.link}`,
      "O link vale por 24 horas e uma vez só.",
      `Validade (UTC): ${input.expiresAt.toISOString()}`,
    ].join("\n"),
  };
}
