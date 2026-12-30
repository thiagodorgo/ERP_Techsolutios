// B-CONFIGURACOES-USUARIO — "Preferências de trabalho": a tela inicial (só as telas do menu da pessoa) e os itens por
// página das listas padrão. Grava com o Salvar da página.
import { useMemo } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import type { PageSize } from "../account.service";
import type { YardOptions } from "../useYardOptions";
import { platformStartPageGroups, startPageGroups } from "../start-page";

const PAGE_SIZES: readonly PageSize[] = [20, 50, 100];

export type WorkSectionProps = {
  /** `""`: a mais indicada para o perfil. */
  readonly startPage: string;
  readonly pageSize: PageSize;
  readonly scope: "tenant" | "platform";
  readonly onStartPageChange: (value: string) => void;
  readonly onPageSizeChange: (value: PageSize) => void;
  /** `""`: todos os pátios da pessoa. */
  readonly defaultYard: string;
  readonly yards: YardOptions;
  readonly onDefaultYardChange: (value: string) => void;
};

export function WorkSection({ startPage, pageSize, scope, onStartPageChange, onPageSizeChange, defaultYard, yards, onDefaultYardChange }: WorkSectionProps) {
  const { session } = useAuth();
  const { permissions, navigation: menu } = usePermissions();
  const groups = useMemo(() => {
    const user = { roles: session?.user?.roles ?? [], permissions, backendRoles: session?.user?.backendRoles };
    if (scope === "platform") return platformStartPageGroups(user);
    return menu.loading || menu.error ? [] : startPageGroups(user, {
      items: menu.items ?? [],
      governedPaths: menu.governedPaths ?? [],
      enabledModules: menu.enabledModules ?? [],
      allowedScreenIds: menu.allowedScreenIds,
      screenRoutes: menu.screenRoutes,
      hasMetadata: menu.hasMetadata,
    });
  }, [scope, session?.user?.roles, session?.user?.backendRoles, permissions, menu]);
  const listed = groups.some((group) => group.items.some((item) => item.path === startPage));

  return (
    <>
      <section className="pat-card" aria-labelledby="cfg-inicial">
        <h2 className="cfg__titulo" id="cfg-inicial">Tela inicial</h2>
        <p className="cfg__sub">A primeira tela que abre quando você entra. A lista mostra só as telas a que você tem acesso.</p>
        <label className="ui-field cfg__campo">
          <span>Abrir em</span>
          <select className="ui-input" value={listed ? startPage : ""} onChange={(event) => onStartPageChange(event.target.value)}>
            <option value="">A mais indicada para o meu perfil</option>
            {groups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.items.map((item) => (
                  <option key={item.path} value={item.path}>{item.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </section>

      {scope === "tenant" ? <section className="pat-card" aria-labelledby="cfg-patio">
        <h2 className="cfg__titulo" id="cfg-patio">Pátio padrão</h2>
        <p className="cfg__sub">
          Processos, Ordens judiciais, Outros destinos, Liberações e Conferência das vistorias abrem neste pátio. Nada fica escondido: é só trocar o pátio ou tirar o filtro na lista.
        </p>
        <label className="ui-field cfg__campo">
          <span>Abrir as listas em</span>
          <select className="ui-input" value={defaultYard} disabled={yards.status === "loading"} onChange={(event) => onDefaultYardChange(event.target.value)}>
            <option value="">Todos os meus pátios</option>
            {defaultYard && !yards.items.some((yard) => yard.id === defaultYard) ? <option value={defaultYard}>Pátio escolhido</option> : null}
            {yards.items.map((yard) => <option key={yard.id} value={yard.id}>{yard.name}</option>)}
          </select>
        </label>
        {yards.status === "error" ? <p className="cfg__erro" role="alert">Não foi possível carregar os pátios. Atualize a página para tentar de novo.</p> : null}
        {yards.status === "ready" && yards.items.length === 0 ? <p className="cfg__texto">Nenhum pátio para escolher.</p> : null}
      </section> : null}

      {scope === "tenant" ? <section className="pat-card" aria-labelledby="cfg-pagina-itens">
        <h2 className="cfg__titulo" id="cfg-pagina-itens">Itens por página</h2>
        <p className="cfg__sub">Vale nas listas de Reboques, Financeiras e Credenciais da autoridade.</p>
        <div className="cfg__acoes" role="radiogroup" aria-labelledby="cfg-pagina-itens">
          {PAGE_SIZES.map((size) => (
            <label key={size} className="cfg-escolha">
              <input type="radio" name="itens-por-pagina" value={size} checked={size === pageSize} onChange={() => onPageSizeChange(size)} />
              {size} itens
            </label>
          ))}
        </div>
      </section> : null}
    </>
  );
}
