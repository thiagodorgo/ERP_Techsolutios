import type { NavigationItem, NavigationItemStatus, NavigationScope } from "../../navigation/types";

export type { NavigationItem, NavigationItemStatus, NavigationScope };

export type BackendNavigationItem = {
  id: string;
  label: string;
  description?: string;
  path: string;
  icon: string;
  group: NavigationScope;
  order: number;
  status: NavigationItemStatus;
  requiredPermissions: string[];
  requiredModules?: string[];
  platformOnly?: boolean;
  tenantOnly?: boolean;
  children?: BackendNavigationItem[];
  relatedEndpoints?: string[];
  metadata?: Record<string, unknown>;
};

export type NavigationScreenRoute = { readonly id: string; readonly paths: readonly string[] };

export type BackendNavigationMenuResponse = {
  data?: BackendNavigationItem[];
  items?: BackendNavigationItem[];
  userType?: string;
  tenantId?: string | null;
  metadata?: {
    generatedAt?: string;
    scope?: NavigationScope;
    groups?: NavigationScope[];
    // Ω-ACESSO — paths governados pelo registry backend (para gating dinâmico do sidebar).
    governedPaths?: string[];
    enabledModules?: string[];
    // B-TELAS-PERMISSAO-POR-USUARIO — ids de catálogo com gate efetivo (para o diálogo/outros consumidores).
    allowedScreenIds?: string[];
    screenRoutes?: NavigationScreenRoute[];
    // B-TELAS-PERMISSAO-POR-USUARIO-b — chaves `screen:*` efetivas do próprio ator (deny aplicado, sem bypass).
    allowedScreenPermissions?: string[];
    effectivePermissions?: string[];
  };
};

export type NavigationMenuState = {
  items: NavigationItem[];
  loading: boolean;
  error: Error | null;
  isFallback: boolean;
  hasMetadata: boolean;
  // Ω-ACESSO — conjunto governado pelo backend; vazio no fallback (nada é escondido por provisionamento).
  governedPaths: string[];
  enabledModules: string[];
  allowedScreenIds: string[];
  screenRoutes: NavigationScreenRoute[];
  // B-TELAS-PERMISSAO-POR-USUARIO-b — chaves de tela efetivas do próprio ator; vazio até o menu carregar (fail-closed).
  allowedScreenPermissions: string[];
  effectivePermissions?: string[];
  refetch: () => Promise<void>;
};
