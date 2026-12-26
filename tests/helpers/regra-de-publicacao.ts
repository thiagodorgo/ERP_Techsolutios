import { randomUUID } from "node:crypto";

/**
 * Publicar exige aplicabilidade declarada. Os testes que só precisam de um modelo publicado declaram uma regra
 * que nenhuma ordem de serviço nem processo casa (tipo de serviço único), então a resolução não muda.
 */
export const regraSemEfeito = () => [{ role: "generic" as const, serviceType: `teste-${randomUUID()}` }];
