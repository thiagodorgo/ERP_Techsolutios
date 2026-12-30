import { useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";

import { ErrorState, Skeleton } from "../components/ui";
import { useAuth } from "../providers/AuthProvider";
import { usePermissions } from "../providers/PermissionProvider";

export function PermissionGuard({
  children,
  permissions,
  navigationAllowed,
}: {
  children: ReactNode;
  permissions?: string[];
  navigationAllowed?: boolean;
}) {
  const { isAuthenticated, isLoading } = useAuth();
  const { hasAny, screenAccessLoading, screenAccessError, retryScreenAccess } = usePermissions();
  const [retrying, setRetrying] = useState(false);
  const guardsScreen = navigationAllowed !== undefined || permissions?.some((permission) => permission.startsWith("screen:"));

  if (isLoading) {
    return null;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  // Enquanto o menu (autoridade do conjunto de telas) carrega, a tela protegida NÃO monta.
  if (guardsScreen && screenAccessLoading) {
    return (
      <div className="ps-conteudo__rolagem" data-testid="screen-access-skeleton">
        <Skeleton lines={6} />
      </div>
    );
  }

  // Se o menu falhou, mostra erro com nova tentativa e também NÃO monta (nunca libera por falta de dado).
  if (guardsScreen && screenAccessError) {
    return (
      <ErrorState
        title="Não foi possível carregar seus acessos"
        detail="Confira a conexão e tente novamente."
        actionLabel={retrying ? "Tentando…" : "Tentar novamente"}
        onAction={() => {
          setRetrying(true);
          void retryScreenAccess().finally(() => setRetrying(false));
        }}
      />
    );
  }

  if (navigationAllowed === false || (permissions && !hasAny(permissions))) {
    return (
      <ErrorState
        title="Acesso não autorizado"
        detail="Seu usuário não possui permissão para visualizar esta área."
      />
    );
  }

  return <>{children}</>;
}