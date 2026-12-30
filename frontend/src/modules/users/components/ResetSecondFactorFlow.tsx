import type { CSSProperties } from "react";

import { Alert, Button, Modal } from "../../../components/ui";
import { useSecondFactorReset } from "../useSecondFactorReset";
import type { User, UsersApiContext } from "../users.types";
// B-GRAVE-M11-2FA-RESET — "Redefinir 2º fator": confirmar → o servidor revoga o autenticador, os
// códigos de recuperação não usados, os desafios abertos e as sessões do alvo → o painel mostra as
// contagens. Espelha `ResetPasswordFlow` (mesmo Modal, mesmo rodapé, erro em `Alert role="alert"`),
// com a diferença de que aqui NÃO há segredo a exibir: a pessoa cadastra o autenticador de novo no
// próximo acesso. O gatilho é o botão "Redefinir 2º fator" do diálogo "Editar usuário".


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
        <ul className="ondas-resetsecondfactorflow-1" >
          <li className="ondas-resetsecondfactorflow-2" >
            <span>Autenticadores revogados</span>
            <strong>{state.revokedEnrollments}</strong>
          </li>
          <li className="ondas-resetsecondfactorflow-2" >
            <span>Sessões encerradas</span>
            <strong>{state.revokedSessions}</strong>
          </li>
          <li className="ondas-resetsecondfactorflow-2" >
            <span>Pátios atingidos</span>
            <strong>{state.affectedPatios}</strong>
          </li>
        </ul>
        <p className="ondas-resetsecondfactorflow-3" >A pessoa cadastra o autenticador de novo no próximo acesso, com os códigos de recuperação novos.</p>
        <footer className="ondas-resetsecondfactorflow-4" >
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
      <footer className="ondas-resetsecondfactorflow-4" >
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
