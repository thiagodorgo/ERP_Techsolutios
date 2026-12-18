import { useScreenAppearance } from "../../../appearance";
import { ExitQueueScreen } from "./ExitQueueScreen";

// B-LEG-M01-01 (fatia 01c) — Ordens judiciais (fila O): veículos entregues a oficial de justiça. Contêiner da aparência
// (chave "ordens-judiciais", a mesma referência de Outros destinos); a tela é a `ExitQueueScreen` na fila `judicial`.
export function JudicialRemovalsPage() {
  const { appearance } = useScreenAppearance("ordens-judiciais");
  return <ExitQueueScreen queue="judicial" appearance={appearance} />;
}

export default JudicialRemovalsPage;
