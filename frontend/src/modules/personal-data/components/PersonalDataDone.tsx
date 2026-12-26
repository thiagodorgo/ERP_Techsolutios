import { Button, Modal } from "../../../components/ui";

export function PersonalDataDone({ newEmail, onClose }: { readonly newEmail: string | null; readonly onClose: () => void }) {
  return (
    <Modal title="Dados completos" open onClose={onClose}>
      <p role="status">
        Obrigado. O seu cadastro está completo.
        {newEmail ? ` Da próxima vez, entre com o e-mail ${newEmail}.` : ""}
      </p>
      <footer className="dados-pessoais__rodape">
        <Button type="button" autoFocus onClick={onClose}>
          Continuar
        </Button>
      </footer>
    </Modal>
  );
}
