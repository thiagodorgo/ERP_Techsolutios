import { useRef, useState } from "react";

import { interpretAdminInvitation, interpretResendInvitationError, type InvitationOutcome } from "../../users/users.adapter";
import type { InvitationStatus } from "../../users/users.types";
import { resendTenantAdminInvitation } from "../platform.service";

/**
 * Convite do administrador criado pela plataforma: o aviso de como o envio saiu e o "Reenviar convite" (um pedido
 * por vez). Sem a identidade da pessoa não há o que reenviar, e o botão não aparece.
 */
export function useAdminInvitationResend(input: {
  readonly tenantId: string;
  readonly userId: string | undefined;
  readonly email: string;
  readonly status: Exclude<InvitationStatus, "disabled"> | null;
}) {
  const [resent, setResent] = useState<InvitationOutcome | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const initial = input.status ? interpretAdminInvitation(input.status, input.email) : null;
  const outcome = resent ?? initial;

  async function resend() {
    if (inFlight.current || !input.userId || !initial) return;
    inFlight.current = true;
    setSending(true);
    try {
      await resendTenantAdminInvitation(input.tenantId, input.userId);
      setResent({ title: "Convite enviado", message: `Convite reenviado para ${input.email}.`, resend: false });
    } catch (error) {
      setResent({ title: initial.title, message: interpretResendInvitationError(error), resend: true });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return { outcome, sending, resend: input.userId ? () => void resend() : undefined };
}
