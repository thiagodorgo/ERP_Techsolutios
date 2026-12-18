import { useScreenAppearance } from "../../../appearance";
import { ExitQueueScreen } from "./ExitQueueScreen";

// B-LEG-M01-01 (fatia 01c) — Outros destinos (fila R): veículos que saíram do pátio sem retirada pelo proprietário.
// Contêiner da aparência (chave "outros-destinos", referência `outros-destinos-ordens-judiciais-3opcoes.reference.html`);
// a tela em si é a `ExitQueueScreen`, a mesma das Ordens judiciais, na fila `other_destinations`.
export function OtherDestinationsPage() {
  const { appearance } = useScreenAppearance("outros-destinos");
  return <ExitQueueScreen queue="other_destinations" appearance={appearance} />;
}

export default OtherDestinationsPage;
