// B-LEG-M08-04 — pré-condições da fusão e da desfusão, iguais para o repositório em memória e o Prisma.
// O repositório chama estas funções DEPOIS de travar as linhas, com o estado relido.
import { PartyError, type Party } from "../party.types.js";
import { hasDocument, isMerged } from "./party-dedup.js";

export function notFound(): never {
  throw new PartyError(404, "PARTY_NOT_FOUND", "not_found", "Person was not found.");
}

function conflict(reason: string, message: string): never {
  throw new PartyError(409, "PARTY_MERGE_CONFLICT", reason, message);
}

function invalid(reason: string, message: string): never {
  throw new PartyError(422, "PARTY_MERGE_INVALID", reason, message);
}

export function assertMergeAllowed(target: Party | undefined, merged: Party | undefined, mergedHasChildren: boolean): asserts target is Party {
  if (!target || !merged) notFound();
  if (isMerged(target)) conflict("target_is_merged", "The target person was merged into another person.");
  if (isMerged(merged)) conflict("already_merged", "This person is already merged.");
  if (mergedHasChildren) conflict("has_merged_parties", "Undo the merges into this person before merging it.");
  // Duas pessoas com documento são pessoas diferentes: a chave é única por organização (§3.4,
  // "nome igual com documento diferente" nunca funde).
  if (hasDocument(target) && hasDocument(merged)) invalid("distinct_documents", "Two people with documents are different people.");
  // O documento nunca fica do lado fundido: a busca por documento continua achando a pessoa vigente.
  if (hasDocument(merged)) invalid("target_without_document", "The person with the document must be the one that stays.");
}

export function mergeReason(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new PartyError(400, "PARTY_VALIDATION_ERROR", "reason", "reason is required.");
  const reason = value.trim();
  if (reason.length > 500) throw new PartyError(400, "PARTY_VALIDATION_ERROR", "reason", "reason must have at most 500 characters.");
  return reason;
}

export function unmergeConflict(reason: string): never {
  return conflict(reason, reason === "not_merged" ? "This person is not merged." : "The merge changed since it was recorded; nothing was undone.");
}
