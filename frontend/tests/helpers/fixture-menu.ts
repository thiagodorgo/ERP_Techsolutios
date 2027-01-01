import { getMockNavigationMenu } from "../../src/modules/navigation/navigation.mock";
import { getStoredAuthSession } from "../../src/modules/auth/auth.storage";

// Nos cenários sem exceções individuais, a lista de telas da fixture representa
// também a decisão do servidor. A aplicação ainda precisa consultar o menu.
export function fixtureMenuMetadata() {
  const permissions = getStoredAuthSession()?.user.permissions ?? [];
  return { effectivePermissions: [...permissions], allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")) };
}

export function fixtureMenuResponse(input: unknown, method = "GET") {
  const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost");
  if (method !== "GET" || url.pathname !== "/api/v1/navigation/menu") return undefined;
  return Response.json({ data: getMockNavigationMenu().data, metadata: fixtureMenuMetadata() });
}

export function fixtureNavigationMenu(...args: Parameters<typeof getMockNavigationMenu>) {
  const menu = getMockNavigationMenu(...args);
  return { ...menu, metadata: { ...menu.metadata, ...fixtureMenuMetadata(),
    get effectivePermissions() { return getStoredAuthSession()?.user.permissions ?? []; },
  } };
}