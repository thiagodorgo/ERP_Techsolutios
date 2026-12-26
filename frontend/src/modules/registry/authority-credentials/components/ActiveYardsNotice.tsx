import { Alert, Button, Skeleton } from "../../../../components/ui";
import type { ActiveYards } from "../useActiveYards";

/** O que impede a escolha do pátio: sem permissão, falha, leitura em andamento ou nenhum pátio ativo. */
export function ActiveYardsNotice({ source: { yards, failed, allowed, reload }, emptyDetail }: { readonly source: ActiveYards; readonly emptyDetail: string }) {
  if (!allowed) return <Alert title="Acesso não permitido" tone="warning">Seu perfil não pode consultar os pátios. Peça ao administrador da organização.</Alert>;
  if (failed) return <Alert title="Não foi possível carregar os pátios." tone="danger"><Button type="button" size="sm" variant="secondary" onClick={reload}>Tentar de novo</Button></Alert>;
  if (!yards) return <><span className="sr-only">Carregando pátios</span><Skeleton lines={2} /></>;
  return yards.length === 0 ? <Alert title="Nenhum pátio ativo" tone="warning">{emptyDetail}</Alert> : null;
}
