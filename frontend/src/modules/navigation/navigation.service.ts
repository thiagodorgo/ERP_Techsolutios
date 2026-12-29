import { isMockMode } from "../../config/env";
import { apiRequest, type ApiReadOptions } from "../../services/api/client";
import { getMockNavigationMenu } from "./navigation.mock";
import type { BackendNavigationMenuResponse, NavigationScope } from "./navigation.types";

/** `context`: a sessão que ainda não é a da tela (a entrada na organização pergunta o menu antes de abrir a tela inicial). */
export async function getNavigationMenu(scope?: NavigationScope, context?: { readonly token?: string; readonly tenantId?: string } & ApiReadOptions): Promise<BackendNavigationMenuResponse> {
  if (isMockMode()) {
    if (context?.expectedStatus === undefined) return getMockNavigationMenu(scope);
  }

  return apiRequest<BackendNavigationMenuResponse>(navigationMenuPath(scope), context);
}

function navigationMenuPath(scope?: NavigationScope): string {
  return scope ? `/navigation/menu?scope=${encodeURIComponent(scope)}` : "/navigation/menu";
}
