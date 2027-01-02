import { defineConfig, loadEnv } from "vite";

import { parseApiBase } from "./build-config";

// Ω5P PR-18a — build ISOLADO do authority-portal (2º PWA público, fora de frontend/; BFF/PWA separados — D-Ω5P-11).
// Zero vite-plugin-pwa (manifest + service-worker à mão → evita dependência nova / junta-5 — D-Ω5P-PORTAL-06).
// O BFF público (portal-app) roda em PORTAL_PORT servindo /portal/v1/authority; em dev o proxy encaminha /portal/*.
// `process` é global do Node (o config roda no Node) — declarado aqui para o tsc sem puxar @types/node como
// dependência do PWA (mantém o kit de build enxuto — D-Ω5P-PORTAL-06).
declare const process: { env: Record<string, string | undefined>; cwd(): string };
export default defineConfig(({ mode }) => {
  // Variáveis públicas: o endereço do serviço e a chave SÓ de mapa (restrita ao domínio, a mesma que o site usa).
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    define: {
      __AUTHORITY_API_BASE__: JSON.stringify(parseApiBase(env.VITE_AUTHORITY_API_BASE)),
      __AUTHORITY_MAP_KEY__: JSON.stringify((env.VITE_AWS_LOCATION_MAP_KEY ?? "").trim()),
      __AUTHORITY_MAP_REGION__: JSON.stringify((env.VITE_AWS_LOCATION_REGION ?? "").trim() || "sa-east-1"),
    },
    server: {
      port: 5274,
      proxy: {
        "/portal": {
          target: process.env.AUTHORITY_PORTAL_BFF ?? "http://localhost:3100",
          changeOrigin: true,
        },
      },
    },
  };
});
