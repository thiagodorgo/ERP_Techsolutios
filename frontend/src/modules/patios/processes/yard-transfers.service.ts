import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { listYardsFromApi } from "../yards/yards.service";
import type { YardItem } from "../yards/yards.types";
import { adaptYardTransfersResponse, adaptYardTransferStarted } from "./processes.adapter";
import { ProcessExitError, otherDestinationExitBody, toProcessExitError } from "./processes.service";
import type { OtherDestinationExitInput, ProcessesApiContext, YardTransferStarted, YardTransferView } from "./processes.types";

// Troca de pátio da mesma empresa. Iniciar usa a rota da saída, mas a resposta é a TROCA (sem ato de saída): o veículo segue
// sob a guarda da empresa até a chegada. Alcance de pátio, dívida, vaga e Renajud são do servidor; a tela traduz a recusa.

/** As trocas em andamento que saem de um pátio da pessoa ou chegam a um deles. O servidor não manda dívida aqui. */
export async function listYardTransfers(context: ProcessesApiContext): Promise<readonly YardTransferView[]> {
  if (isMockMode()) return [];
  try {
    const items = adaptYardTransfersResponse(await apiRequest<unknown>("/impound-processes/yard-transfers?status=in_transit", context));
    if (!items) throw new ProcessExitError(502, "yard_transfer_contract_invalid");
    return items;
  } catch (error) {
    throw toProcessExitError(error);
  }
}

const YARD_PAGE = 100;
const YARD_MAX_PAGES = 20;

/** Os pátios ativos que a pessoa alcança, todas as páginas. Leitura que falha é erro, nunca "nenhum pátio". */
export async function listTransferDestinationYards(context: ProcessesApiContext, currentYardId: string | null): Promise<readonly YardItem[]> {
  const yards = new Map<string, YardItem>();
  for (let page = 0; page < YARD_MAX_PAGES; page += 1) {
    const data = await listYardsFromApi(context, { limit: YARD_PAGE, offset: page * YARD_PAGE });
    if (data.source === "fallback") throw new ProcessExitError(0, "yards_unavailable");
    for (const yard of data.items) yards.set(yard.id, yard);
    if (data.items.length < YARD_PAGE || (page + 1) * YARD_PAGE >= data.pagination.total) break;
  }
  return [...yards.values()].filter((yard) => yard.active && yard.id !== currentYardId);
}

/** POST /impound-processes/:id/exits com destino "outro pátio da empresa". Uma transação no servidor; recusa = nada muda. */
export async function startYardTransfer(
  context: ProcessesApiContext,
  processId: string,
  input: Omit<OtherDestinationExitInput, "destinationType" | "destinationYardId" | "destinationSpotId"> & { readonly destinationYardId: string; readonly destinationSpotId: string },
): Promise<YardTransferStarted> {
  if (isMockMode()) throw new ProcessExitError(503, "mock_mode");
  try {
    const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/exits`, { ...context, method: "POST", body: otherDestinationExitBody({ ...input, destinationType: "SAME_TENANT_YARD" }) });
    const started = adaptYardTransferStarted(response);
    if (!started) throw new ProcessExitError(502, "yard_transfer_contract_invalid");
    return started;
  } catch (error) {
    throw toProcessExitError(error);
  }
}

type TransferRef = Pick<YardTransferView, "id" | "processId">;

async function closeTransfer(context: ProcessesApiContext, transfer: TransferRef, gesture: "receive" | "cancel", body: Record<string, unknown>): Promise<void> {
  if (isMockMode()) throw new ProcessExitError(503, "mock_mode");
  try {
    await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(transfer.processId)}/yard-transfers/${encodeURIComponent(transfer.id)}/${gesture}`, { ...context, method: "POST", body });
  } catch (error) {
    throw toProcessExitError(error);
  }
}

/** Chegada: só com a placa conferida; a observação é livre e fica registrada. */
export function receiveYardTransfer(context: ProcessesApiContext, transfer: TransferRef, divergenceNote: string): Promise<void> {
  const note = divergenceNote.trim();
  return closeTransfer(context, transfer, "receive", { plate_confirmed: true, ...(note ? { divergence_note: note } : {}) });
}

export function cancelYardTransfer(context: ProcessesApiContext, transfer: TransferRef, reason: string): Promise<void> {
  return closeTransfer(context, transfer, "cancel", { reason: reason.trim() });
}
