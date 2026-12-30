import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import type { ProcessesApiContext } from "./processes.types";

// B-LEG-M02-04 04c — leitura da comparação entrada × saída (GET /impound-processes/:id/yard-checklist-comparison,
// `impound:read` + `checklist_runs:read`). O servidor compara e decide a prova de retirada; a tela só mostra.

export type YardComparisonState = "comparable" | "missing_entry" | "missing_exit" | "incompatible_models";

export type YardExitProofStatus =
  | "missing_exit" | "not_final" | "not_bound_to_release" | "recipient_signature_pending" | "signature_recipient_changed"
  | "acknowledgement_pending" | "acknowledgement_recipient_changed" | "recipient_mismatch" | "refusal_incomplete"
  | "observation_missing" | "satisfied";

export type YardDifference = { readonly key: string; readonly label: string; readonly entry: string; readonly exit: string };

export type YardExitComparison = {
  readonly state: YardComparisonState;
  readonly entryRunId: string | null;
  readonly exitRunId: string | null;
  readonly entryStatus: string | null;
  readonly exitStatus: string | null;
  readonly differences: readonly YardDifference[];
  readonly acknowledgement: "not_required" | "pending" | "acknowledged";
  readonly lastAcknowledgement: {
    readonly acknowledgedAt: string | null;
    readonly acknowledgedByName: string | null;
    readonly message: string | null;
    readonly observation: string | null;
  } | null;
  readonly hasRelease: boolean;
  readonly recipientName: string | null;
  readonly recipientPartyId: string | null;
  readonly recipientVersion: number | null;
  readonly proof: YardExitProofStatus;
};

export const PROOF_LABELS: Readonly<Record<YardExitProofStatus, string>> = {
  missing_exit: "Vistoria de saída ainda não feita",
  not_final: "Vistoria de saída em andamento",
  not_bound_to_release: "A vistoria de saída não vale para a liberação atual",
  recipient_signature_pending: "Falta a assinatura de quem retira",
  signature_recipient_changed: "Quem retira mudou depois da assinatura",
  acknowledgement_pending: "Falta a ciência de quem retira",
  acknowledgement_recipient_changed: "Quem retira mudou depois da ciência",
  recipient_mismatch: "A ciência é de outra pessoa",
  refusal_incomplete: "Recusa de assinatura sem motivo ou sem as duas testemunhas",
  observation_missing: "Falta a observação sobre o que mudou",
  satisfied: "Prova de retirada completa",
};

export const COMPARISON_NOTES: Readonly<Record<Exclude<YardComparisonState, "comparable">, string>> = {
  missing_entry: "Este processo não tem vistoria de entrada para comparar.",
  missing_exit: "A vistoria de saída ainda não foi feita.",
  incompatible_models: "Entrada e saída usaram formulários diferentes: não há comparação item a item.",
};

const STATES: readonly string[] = ["comparable", "missing_entry", "missing_exit", "incompatible_models"];
const ACKNOWLEDGEMENT: readonly string[] = ["not_required", "pending", "acknowledged"];
const ANSWERS: Readonly<Record<string, string>> = { S: "Sim", N: "Não", A: "Avariado" };

/** A resposta em palavras; objeto (marcação no desenho, arquivo) nunca é despejado cru na tela. */
export function answerText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Sem resposta";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") return value.toLocaleString("pt-BR");
  if (typeof value === "string") return ANSWERS[value] ?? value;
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value.length ? value.map(answerText).join(", ") : "Sem resposta";
  return "Ver na vistoria";
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

export function adaptYardExitComparison(response: unknown): YardExitComparison {
  const data = (response && typeof response === "object" && "data" in response ? (response as { data?: unknown }).data : response) as Record<string, unknown> | null | undefined;
  const state = data?.state;
  const proof = data?.exitProofStatus;
  const acknowledgement = data?.acknowledgementStatus;
  const rawAcknowledgement = data?.acknowledgement;
  const last = rawAcknowledgement && typeof rawAcknowledgement === "object" && !Array.isArray(rawAcknowledgement)
    ? rawAcknowledgement as Record<string, unknown>
    : null;
  if (
    !data || typeof state !== "string" || !STATES.includes(state) || !Array.isArray(data.differences) ||
    typeof proof !== "string" || !Object.hasOwn(PROOF_LABELS, proof) || typeof acknowledgement !== "string" || !ACKNOWLEDGEMENT.includes(acknowledgement)
  ) {
    throw new Error("Resposta inesperada da comparação de vistorias.");
  }
  return {
    state: state as YardComparisonState,
    entryRunId: textOrNull(data.entryRunId),
    exitRunId: textOrNull(data.exitRunId),
    entryStatus: textOrNull(data.entryStatus),
    exitStatus: textOrNull(data.exitStatus),
    differences: data.differences.map((item, index) => {
      const row = (item ?? {}) as Record<string, unknown>;
      return { key: textOrNull(row.componentKey) ?? String(index), label: textOrNull(row.label) ?? "Item da vistoria", entry: answerText(row.entryValue), exit: answerText(row.exitValue) };
    }),
    acknowledgement: acknowledgement as YardExitComparison["acknowledgement"],
    lastAcknowledgement: last
      ? {
        acknowledgedAt: textOrNull(last.acknowledgedAt),
        acknowledgedByName: textOrNull(last.acknowledgedByName),
        message: textOrNull(last.message),
        observation: textOrNull(last.observation),
      }
      : null,
    hasRelease: textOrNull(data.releaseId) !== null,
    recipientName: textOrNull(data.recipientName),
    recipientPartyId: textOrNull(data.recipientPartyId),
    recipientVersion: typeof data.recipientVersion === "number" && Number.isSafeInteger(data.recipientVersion)
      ? data.recipientVersion : null,
    proof: proof as YardExitProofStatus,
  };
}

export async function getYardExitComparison(context: ProcessesApiContext, processId: string): Promise<YardExitComparison | null> {
  if (isMockMode()) return null;
  return adaptYardExitComparison(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/yard-checklist-comparison`, context));
}
