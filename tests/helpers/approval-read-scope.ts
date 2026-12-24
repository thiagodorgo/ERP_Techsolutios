import type { ApprovalReadScope } from "../../src/modules/work-orders/approval.service.js";

/** B-SEG-OS-PATIO — a porta de leitura da OS de quem vê a empresa inteira, para compor o serviço sem o de OS. */
export const LEITURA_DA_EMPRESA_INTEIRA: ApprovalReadScope = {
  readScopeFor: async () => undefined,
  canRead: async () => true,
  yardReadScopeFor: async () => undefined,
  readableWorkOrderIds: async () => undefined,
};
