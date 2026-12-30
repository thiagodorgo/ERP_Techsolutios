// B-GRV-TELA-OPERACAO-PATIO (J1-01) — a MESMA régua da rota /patios/processos/:processId
// (ProcessoDossiePage) para quem abre o Dossiê pela JANELA (VehicleDossieModal): a leitura do
// detalhe exige impound:read e, para perfis do sistema antigo (legacy_*), também uma das telas
// que autorizam o detalhe — screen:patios.processes OU screen:patios.processDetail. Sem isto, um
// perfil legado com impound:read (mas sem a concessão da tela) abriria a janela e leria a placa
// enquanto a rota direta nega. O predicado é separado do hook para ser testável com `node --test`.
import { canAccessExitQueue } from "../../../layouts/appSidebarNav";

const DOSSIE_READ_ACTION = ["impound:read"] as const;
const DOSSIE_SCREENS = ["screen:patios.processes", "screen:patios.processDetail"] as const;

export function canReadProcessDossie(
  permissions: readonly string[],
  backendRoles: readonly string[] | undefined,
): boolean {
  return canAccessExitQueue(permissions, backendRoles, DOSSIE_READ_ACTION, DOSSIE_SCREENS);
}