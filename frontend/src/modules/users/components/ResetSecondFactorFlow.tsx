import type { CSSProperties } from "react";

import { Alert, Button, Modal } from "../../../components/ui";
import { useSecondFactorReset } from "../useSecondFactorReset";
import type { User, UsersApiContext } from "../users.types";

// B-GRAVE-M11-2FA-RESET — "Redefinir 2º fator": confirmar → o servidor revoga o autenticador, os
// códigos de recuperação não usados, os desafios abertos e as sessões do alvo → o painel mostra as
// contagens. Espelha `ResetPasswordFlow` (mesmo Modal, mesmo rodapé, erro em `Alert role="alert"`),
// com a diferença de que aqui NÃO há segredo a exibir: a pessoa cadastra o autenticador de novo no
// próximo acesso. O gatilho é o botão "Redefinir 2º fator" do diálogo "Editar usuário".

const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };
const summaryStyle: CSSProperties = {
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-6)",
  padding: "var(--space-10) var(--space-12)",
  margin: "var(--space-12) 0",
  listStyle: "none",
};
const summaryItemStyle: CSSProperties = { display: "flex", justifyContent: "space-between", gap: "var(--space-8)" };
const hintStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };

export function ResetSecondFactorFlow({
  user,
  context,
  onClose,
}: {
  readonly user: User;
  readonly context: UsersApiContext;
  readonly onClose: () => void;
}) {
  const { state, reset, dismiss } = useSecondFactorReset(context);

  function close() {
    dismiss();
    onClose();
  }

  if (state.status === "done") {
    return (
      <Modal title="2º fator redefinido" open onClose={close}>
        <p>
          O 2º fator de <strong>{user.name}</strong> foi redefinido. O autenticador e os códigos de recuperação antigos
          deixaram de valer e as sessões abertas foram encerradas.
        </p>
        <ul style={summaryStyle}>
          <li style={summaryItemStyle}>
            <span>Autenticadores revogados</span>
            <strong>{state.revokedEnrollments}</strong>
          </li>
          <li style={summaryItemStyle}>
            <span>Sessões encerradas</span>
            <strong>{state.revokedSessions}</strong>
          </li>
          <li style={summaryItemStyle}>
            <span>Pátios atingidos</span>
            <strong>{state.affectedPatios}</strong>
          </li>
        </ul>
        <p style={hintStyle}>A pessoa cadastra o autenticador de novo no próximo acesso, com os códigos de recuperação novos.</p>
        <footer style={footerStyle}>
          <Button type="button" onClick={close}>
            Fechar
          </Button>
        </footer>
      </Modal>
    );
  }

  const loading = state.status === "loading";
  return (
    <Modal title="Redefinir 2º fator" open onClose={close}>
      {state.status === "error" ? (
        <div role="alert">
          <Alert title="Não foi possível redefinir" tone="danger">
            {state.message}
          </Alert>
        </div>
      ) : null}
      <p>
        Redefinir o 2º fator de <strong>{user.name}</strong>? O autenticador e os códigos de recuperação atuais deixam de
        valer, as sessões abertas são encerradas e a pessoa cadastra o autenticador de novo no próximo acesso.
      </p>
      <footer style={footerStyle}>
        <Button type="button" variant="ghost" onClick={close} disabled={loading}>
          Cancelar
        </Button>
        <Button type="button" variant="danger" onClick={() => void reset(user.id)} disabled={loading}>
          {loading ? "Redefinindo…" : "Redefinir 2º fator"}
        </Button>
      </footer>
    </Modal>
  );
}
