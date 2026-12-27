import type { CSSProperties } from "react";
import { useRef, useState } from "react";

import { Alert, Button, Modal } from "../../../components/ui";
import { interpretResendInvitationError } from "../users.adapter";
import { resendInvitation } from "../users.service";
import type { User, UsersApiContext } from "../users.types";

// B-SENHA-CONVITE (F4) — "Reenviar convite": confirmar → o servidor envia um link novo → aviso. Molde:
// `ResetPasswordFlow` (mesmo modal, carregando e erro em frase fixa). Quem decide se pode é o servidor.

const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };

type ResendState = { readonly status: "idle" | "loading" | "sent" } | { readonly status: "error"; readonly message: string };

export function ResendInvitationFlow({
  user,
  context,
  onClose,
  onSent,
}: {
  readonly user: User;
  readonly context: UsersApiContext;
  readonly onClose: () => void;
  /** Depois do envio confirmado: quem abriu recarrega a linha. */
  readonly onSent?: () => void;
}) {
  const [state, setState] = useState<ResendState>({ status: "idle" });
  const inFlight = useRef(false);

  async function resend() {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ status: "loading" });
    try {
      await resendInvitation(context, user.id);
      setState({ status: "sent" });
      onSent?.();
    } catch (error) {
      setState({ status: "error", message: interpretResendInvitationError(error) });
    } finally {
      inFlight.current = false;
    }
  }

  const loading = state.status === "loading";
  return (
    <Modal title="Reenviar convite" open onClose={onClose}>
      {state.status === "error" ? (
        <div role="alert">
          <Alert title="Não foi possível reenviar" tone="danger">
            {state.message}
          </Alert>
        </div>
      ) : null}
      {state.status === "sent" ? (
        <p role="status">Convite reenviado para {user.email}.</p>
      ) : (
        <p>
          Reenviar o convite para <strong>{user.name}</strong>? Um link novo vai para {user.email} e o link anterior deixa
          de valer.
        </p>
      )}
      <footer style={footerStyle}>
        {state.status === "sent" ? (
          <Button type="button" onClick={onClose}>
            Fechar
          </Button>
        ) : (
          <>
            <Button type="button" variant="ghost" onClick={onClose} disabled={loading}>
              Cancelar
            </Button>
            <Button type="button" onClick={() => void resend()} disabled={loading}>
              {loading ? "Reenviando…" : "Reenviar convite"}
            </Button>
          </>
        )}
      </footer>
    </Modal>
  );
}
