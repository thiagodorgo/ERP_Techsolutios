import { Alert, Button, Modal } from "../../../components/ui";
import type { InvitationOutcome } from "../users.adapter";

if (typeof window !== "undefined" && import.meta.env?.MODE) void import("./user-credential-dialog.css");

// B-SENHA-CONVITE (F4) — o resultado do convite por e-mail depois de criar um usuário (Usuários) ou um administrador
// (console). Molde: `TemporaryPasswordDialog` (mesmo modal e mesmo rodapé). "Reenviar convite" só quando há quem trate.

export function InvitationResultDialog({
  outcome,
  onResend,
  onClose,
}: {
  readonly outcome: InvitationOutcome;
  readonly onResend?: () => void;
  readonly onClose: () => void;
}) {
  const canResend = outcome.resend && Boolean(onResend);
  return (
    <Modal title={outcome.title} open onClose={onClose}>
      {outcome.resend ? (
        <div role="alert">
          <Alert title="Atenção" tone="warning">
            {outcome.message}
          </Alert>
        </div>
      ) : (
        <p role="status">{outcome.message}</p>
      )}
      <footer className="user-credential-dialog__footer">
        <Button type="button" variant={canResend ? "ghost" : "primary"} onClick={onClose}>
          Fechar
        </Button>
        {canResend ? (
          <Button type="button" onClick={onResend}>
            Reenviar convite
          </Button>
        ) : null}
      </footer>
    </Modal>
  );
}
