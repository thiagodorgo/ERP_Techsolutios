import { Button, Modal } from "../../../components/ui";

export function PersonalDataDone({ onClose }: { readonly onClose: () => void }) {
  return (
    <Modal title="Dados completos" open onClose={onClose}>
      <p role="status">Obrigado. O seu cadastro está completo.</p>
      <footer className="dados-pessoais__rodape">
        <Button type="button" autoFocus onClick={onClose}>
          Continuar
        </Button>
      </footer>
    </Modal>
  );
}
