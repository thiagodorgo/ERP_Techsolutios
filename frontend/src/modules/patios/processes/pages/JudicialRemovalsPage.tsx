import { ExitQueueScreen } from "./ExitQueueScreen";

// B-LEG-M01-01 (fatia 01c) — Ordens judiciais (fila O): veículos entregues a oficial de justiça. A tela é a
// `ExitQueueScreen` na fila `judicial` (um só desenho).
export function JudicialRemovalsPage() {
  return <ExitQueueScreen queue="judicial" />;
}

export default JudicialRemovalsPage;
