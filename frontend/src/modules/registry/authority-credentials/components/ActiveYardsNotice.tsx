import { StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Skeleton } from "../../../../components/ui";
import type { ActiveYards } from "../useActiveYards";

/** O que impede a escolha do pátio: sem permissão, falha, leitura em andamento ou nenhum pátio ativo. */
export function ActiveYardsNotice({ source: { yards, failed, allowed, reload }, emptyDetail }: { readonly source: ActiveYards; readonly emptyDetail: string }) {
  if (!allowed) return <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar os pátios. Peça ao administrador da organização." />;
  if (failed) return <StatePanel embedded tone="error" title="Não foi possível carregar os pátios." detail="Tente consultar os pátios novamente." actions={<StatePanelAction variant="secondary" label="Tentar de novo" onClick={reload} />} />;
  if (!yards) return <><span className="sr-only">Carregando pátios</span><Skeleton lines={2} /></>;
  return yards.length === 0 ? <StatePanel embedded tone="empty" title="Nenhum pátio ativo" detail={emptyDetail} /> : null;
}
