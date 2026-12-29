import { ExitQueueScreen } from "./ExitQueueScreen";

// B-LEG-M01-01 (fatia 01c) — Outros destinos (fila R): veículos que saíram do pátio sem retirada pelo proprietário.
// A tela é a `ExitQueueScreen`, a mesma das Ordens judiciais, na fila `other_destinations` (um só desenho).
export function OtherDestinationsPage() {
  return <ExitQueueScreen queue="other_destinations" />;
}

export default OtherDestinationsPage;
