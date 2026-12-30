import type { CSSProperties } from "react";

import { Alert, Button, Modal } from "../../../components/ui";
import type { InvitationOutcome } from "../users.adapter";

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
      <footer className="ondas-invitationresultdialog-1" >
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
