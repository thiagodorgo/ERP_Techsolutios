import React from "react";
import { renderToString } from "react-dom/server";

import { AuthProvider } from "../../src/providers/AuthProvider";
import { PermissionProvider } from "../../src/providers/PermissionProvider";
import { TenantProvider } from "../../src/providers/TenantProvider";

const g = globalThis as unknown as { window?: Record<string, unknown> };
g.window ??= {};
g.window.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };

/** Página que lê o acesso da sessão, sem ninguém autenticado: nenhum perfil e nenhuma permissão. */
export function renderWithoutAccess(page: React.ReactElement): string {
  return renderToString(<AuthProvider><TenantProvider><PermissionProvider>{page}</PermissionProvider></TenantProvider></AuthProvider>);
}
