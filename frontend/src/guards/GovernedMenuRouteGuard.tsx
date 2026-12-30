import { useRef, type ReactNode } from "react";
import { useOutletContext } from "react-router-dom";

import { ErrorState } from "../components/ui";
import { canAccessGovernedMenuPath } from "../layouts/appSidebarNav";
import type { ReportNavigationOutletContext } from "../modules/navigation/report-navigation.access";

export function GovernedMenuRouteGuard({ children, path }: { readonly children: ReactNode; readonly path: string }) {
  const navigation = useOutletContext<ReportNavigationOutletContext | null>();
  // Menu relido com a tela aberta (a sessão renovou em outra aba): o que a pessoa digitou fica. Troca de organização,
  // de usuário ou de rota recomeça do zero; a resposta nova do menu volta a decidir.
  const screen = navigation?.identity ? `${navigation.identity}|${path}` : null;
  const opened = useRef<string | null>(null);
  if (navigation?.navigationLoading) return screen && opened.current === screen ? <>{children}</> : null;
  const allowed = navigation !== null && canAccessGovernedMenuPath(navigation.reportSession.menu, path);
  opened.current = allowed ? screen : null;
  return allowed
    ? <>{children}</>
    : <ErrorState title="Acesso não autorizado" detail="Seu usuário não possui permissão para visualizar esta área." />;
}
