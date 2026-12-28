import { apiRequest, type ApiReadOptions } from "../../../../services/api/client";
import type { ProcessesApiContext } from "../processes.types";

export async function issueQrLabel(context: ProcessesApiContext, processId: string): Promise<string> {
  const { data } = await apiRequest<{ data: { code: string } }>(
    `/impound-processes/${encodeURIComponent(processId)}/qr-label`,
    { ...context, method: "GET" },
  );
  return data.code;
}

export async function resolveQrLabel(
  context: ProcessesApiContext,
  code: string,
  { signal }: Pick<ApiReadOptions, "signal"> = {},
): Promise<string> {
  const { data } = await apiRequest<{ data: { processId: string } }>(
    `/impound-qr/${encodeURIComponent(code)}`,
    { ...context, method: "GET", signal, suppressScreenRefusal: true },
  );
  if (typeof data?.processId !== "string" || !data.processId.trim()) {
    throw new Error("A resposta da etiqueta não contém o identificador do processo.");
  }
  return data.processId;
}
