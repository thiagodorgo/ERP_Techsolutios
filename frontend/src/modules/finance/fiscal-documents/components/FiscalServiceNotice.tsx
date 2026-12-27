import { AlertTriangle, Settings } from "lucide-react";
import { Link } from "react-router-dom";

import { FISCAL_CONFIGURATION_PATH } from "../../../../layouts/appSidebarNav";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { FISCAL_SERVICE_PENDING } from "../fiscal-documents.labels";
import type { PendingFiscalService } from "../useNfsePreviews";

/**
 * F19 (4B) — o caminho para resolver a cobrança sem serviço fiscal. O atalho exige as DUAS respostas: a chave de quem
 * configura e o servidor dizer que ele configura ESTE pátio. Sem as duas, a tela diz com quem falar.
 */
export function FiscalServiceShortcut({ pending, yardId }: { readonly pending: PendingFiscalService; readonly yardId: string | null }) {
  const { can } = usePermissions();
  const canManageFiscalConfig = can("fiscal_config:manage");
  const { canManageSelectedYard } = pending;
  return canManageFiscalConfig && canManageSelectedYard ? (
    <Link className="pat-btn nfse-atalho" to={yardId ? `${FISCAL_CONFIGURATION_PATH}?patio=${encodeURIComponent(yardId)}` : FISCAL_CONFIGURATION_PATH}>
      <Settings size={13} aria-hidden="true" />
      Configurar serviço fiscal
    </Link>
  ) : (
    <span>Peça ao responsável fiscal para escolher.</span>
  );
}

/** O aviso ANTES de emitir, na linha, na janela e no formulário da ficha. */
export function FiscalServiceNotice({ pending, yardId, checking, onRecheck }: {
  readonly pending: PendingFiscalService;
  readonly yardId: string | null;
  readonly checking: boolean;
  readonly onRecheck: () => void;
}) {
  return (
    <div role="note" data-sem-servico-fiscal="" className="pat-banner pat-banner--warning nfse-aviso">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>{FISCAL_SERVICE_PENDING}</span>
      <FiscalServiceShortcut pending={pending} yardId={yardId} />
      <button type="button" className="pat-link" disabled={checking} onClick={onRecheck}>
        {checking ? "Verificando…" : "Verificar de novo"}
      </button>
    </div>
  );
}
