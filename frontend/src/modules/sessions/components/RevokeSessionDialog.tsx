import { DetailProp } from "../../../components/patterns";
import { Alert, Button, Modal } from "../../../components/ui";
import { SESSION_REVOKE_CONFIRM } from "../sessions.adapter";
import type { SessionView } from "../sessions.types";

// Confirmação antes de revogar (nunca revoga direto). Mostra o usuário/dispositivo da sessão (§2.8: só o
// rótulo grosseiro, nunca IP/token) e o caveat honesto da janela de ~15 min do access token JWT.
export function RevokeSessionDialog({
  session,
  busy,
  onConfirm,
  onClose,
}: {
  readonly session: SessionView;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Modal title="Revogar sessão" size="lg" open onClose={onClose}>
      <div className="page-stack">
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <DetailProp label="Usuário">{session.userLabel}</DetailProp>
          <DetailProp label="Dispositivo">{session.deviceLabel}</DetailProp>
        </div>

        <Alert title="Encerramento não é instantâneo" tone="warning">
          {SESSION_REVOKE_CONFIRM}
        </Alert>

        <div className="quitacao__rodape">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="button" variant="danger" onClick={onConfirm} disabled={busy}>
            {busy ? "Revogando…" : "Revogar sessão"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
