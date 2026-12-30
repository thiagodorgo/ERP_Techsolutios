import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest, type ApiErrorYardTransferArrival } from "../../../services/api/client";
import { adaptYardTransferOptions, adaptYardTransfersResponse, adaptYardTransferStarted } from "./processes.adapter";
import { ProcessExitError, otherDestinationExitBody, toProcessExitError } from "./processes.service";
import type { OtherDestinationExitInput, ProcessesApiContext, YardTransferOption, YardTransferStarted, YardTransferView } from "./processes.types";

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

/** Para onde o veículo pode ir, com as vagas livres. Quem pode, e quais pátios, é o servidor que decide, como no registro. */
export async function listYardTransferOptions(context: ProcessesApiContext, processId: string): Promise<readonly YardTransferOption[]> {
  if (isMockMode()) return [];
  try {
    const options = adaptYardTransferOptions(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/yard-transfer-options`, context));
    if (!options) throw new ProcessExitError(502, "yard_transfer_contract_invalid");
    return options;
  } catch (error) {
    throw toProcessExitError(error);
  }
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

export class YardTransferArrivalConflict extends ProcessExitError {
  constructor(readonly current: ApiErrorYardTransferArrival) {
    super(409, "yard_transfer_arrival_changed");
  }
}

async function closeTransfer(context: ProcessesApiContext, transfer: TransferRef, gesture: "receive" | "cancel", body: Record<string, unknown>): Promise<void> {
  if (isMockMode()) throw new ProcessExitError(503, "mock_mode");
  try {
    await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(transfer.processId)}/yard-transfers/${encodeURIComponent(transfer.id)}/${gesture}`, { ...context, method: "POST", body });
  } catch (error) {
    if (gesture === "receive" && error instanceof ApiError && error.yardTransferArrival) {
      throw new YardTransferArrivalConflict(error.yardTransferArrival);
    }
    throw toProcessExitError(error);
  }
}

/** Chegada vinculada aos dados que a pessoa viu na janela. */
export function receiveYardTransfer(
  context: ProcessesApiContext,
  transfer: TransferRef,
  confirmed: Pick<ApiErrorYardTransferArrival, "vehiclePlate" | "toSpotId" | "toSpotCode">,
  clientActionId: string,
  divergenceNote: string,
): Promise<void> {
  const note = divergenceNote.trim();
  return closeTransfer(context, transfer, "receive", {
    plate_confirmed: true,
    confirmed_plate: confirmed.vehiclePlate,
    confirmed_spot_id: confirmed.toSpotId,
    confirmed_spot_code: confirmed.toSpotCode,
    client_action_id: clientActionId,
    ...(note ? { divergence_note: note } : {}),
  });
}

export function cancelYardTransfer(context: ProcessesApiContext, transfer: TransferRef, reason: string): Promise<void> {
  return closeTransfer(context, transfer, "cancel", { reason: reason.trim() });
}
