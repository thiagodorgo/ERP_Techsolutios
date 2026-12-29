import type { ReactNode } from "react";
import { useOutletContext } from "react-router-dom";

import { ErrorState } from "../components/ui";
import { canAccessGovernedMenuPath } from "../layouts/appSidebarNav";
import type { ReportNavigationOutletContext } from "../modules/navigation/report-navigation.access";

export function GovernedMenuRouteGuard({ children, path }: { readonly children: ReactNode; readonly path: string }) {
  const navigation = useOutletContext<ReportNavigationOutletContext | null>();
  if (navigation?.navigationLoading) return null;
  return navigation && canAccessGovernedMenuPath(navigation.reportSession.menu, path)
    ? <>{children}</>
    : <ErrorState title="Acesso não autorizado" detail="Seu usuário não possui permissão para visualizar esta área." />;
}
