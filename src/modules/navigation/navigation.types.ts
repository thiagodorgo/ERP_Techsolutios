export type NavigationScope = "platform" | "tenant" | "operations" | "logistics" | "finance";

export type NavigationStatus =
  | "implemented"
  | "partial"
  | "mock"
  | "planned"
  | "backend-ready"
  | "frontend-ready"
  | "future";

export type NavigationItem = {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly path: string;
  readonly icon: string;
  readonly group: NavigationScope;
  readonly order: number;
  readonly status: NavigationStatus;
  readonly requiredPermissions: readonly string[];
  readonly requiredScreenPermissions?: readonly string[];
  // Chaves que o item exige TODAS, além das duas listas acima (em que basta uma). Só governa o menu: não vira chave
  // de entrada da tela nem padrão derivado.
  readonly requiredAllPermissions?: readonly string[];
  // Ω5P PR-15a + B-LEG-M06-03 — ALVO da suíte backend da tela classificada: quando presente, o screen-access
  // cataloga a partir DAQUI (não de requiredPermissions). requiredPermissions segue sendo o predicado de
  // VISIBILIDADE do menu (esconde-fino), enquanto actionPermissions é o conjunto de AÇÕES que a ROTA exige
  // (a autoridade do 403). Desacoplado para a tela cujo predicado de leitura (impound:read) difere das ações
  // que as rotas exigem (impound:transition + auction:*).
  readonly actionPermissions?: readonly string[];
  readonly requiredModules?: readonly string[];
  readonly requiredAccessScope?: "ORGANIZATION";
  readonly platformOnly?: boolean;
  readonly tenantOnly?: boolean;
  readonly children?: readonly NavigationItem[];
  readonly relatedEndpoints?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
};

export type NavigationMenuContext = {
  readonly organizationWide?: boolean;
  readonly userId?: string;
  readonly tenantId?: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly deniedPermissions?: readonly string[];
  readonly enabledModules?: readonly string[];
  readonly scope?: NavigationScope;
};

export type NavigationMenuResponse = {
  readonly data: readonly NavigationItem[];
  readonly metadata: {
    readonly generatedAt: string;
    readonly scope?: NavigationScope;
    readonly groups: readonly NavigationScope[];
  };
};
