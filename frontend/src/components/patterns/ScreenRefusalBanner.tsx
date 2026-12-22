import { AlertTriangle } from "lucide-react";
import { useEffect } from "react";

import { clearScreenNotices, useScreenNotices } from "../../services/api/screen-refusal";

// B-GRV-TELA-OPERACAO-PATIO (F3) — uma faixa por página, no molde do StaleDataBanner: diz o que o acesso da pessoa não
// inclui (mesmo quando o serviço engole a recusa) e o que não pôde ser lido. Some ao trocar de página.

function joinParts(labels: readonly string[]): string {
  if (labels.length < 2) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} e ${labels[labels.length - 1]}`;
}

export function ScreenRefusalBanner({ page }: { readonly page: string }) {
  const notices = useScreenNotices(page);
  useEffect(() => () => clearScreenNotices(page), [page]);

  const labels = (kind: "read" | "action" | "unread") => notices.filter((notice) => notice.kind === kind).map((notice) => notice.label);
  const reads = labels("read");
  const actions = labels("action");
  const unread = labels("unread");
  if (notices.length === 0) return null;

  return (
    <div role="status" data-state="screen-refusal" className="pat-banner pat-banner--warning">
      <AlertTriangle size={14} aria-hidden="true" />
      <div style={{ flex: "1 1 0", minWidth: 0 }}>
        {reads.length > 0 ? <p>Parte desta tela não carregou: o seu acesso não inclui {joinParts(reads)}. Peça ao administrador.</p> : null}
        {actions.length > 0 ? <p>A ação não foi feita: o seu acesso não inclui {joinParts(actions)}. Peça ao administrador.</p> : null}
        {unread.length > 0 ? <p>Não foi possível ler {joinParts(unread)}.</p> : null}
      </div>
      {unread.length > 0 ? (
        <button type="button" className="pat-link" onClick={() => notices.forEach((notice) => notice.retry?.())}>
          Tentar de novo
        </button>
      ) : null}
    </div>
  );
}
