// B-LIBERACAO-VERSAO (F1) — versão de conteúdo da liberação: uma função pura para banco e memória.
// A regra compara o token que a tela viu (`<id da liberação>:<número>`) com o que foi gravado desde lá,
// na mesma transação em que grava, com a linha travada. NUNCA compara valor na tela e NUNCA guarda valor
// em field_versions (só a versão e o autor). Não importa Prisma (os testes da tela importam este arquivo).

import { ReleaseError } from "./release.types.js";
import type { FieldVersions, ImpoundRelease } from "./release.types.js";

// Cartões de conteúdo. Conflito é POR CARTÃO: quem salva o contato conflita com quem retira/contato/nota/data;
// quem salva o transporte, só com transporte; quem conclui, com os dois.
export const RECIPIENT_GROUP = [
  "recipientPartyId", "recipientName", "recipientDocument", "recipientRelationship",
  "invoiceRecipientRole", "releaseDateInformed", "recipientPhone", "recipientPostalCode",
  "recipientStreet", "recipientNumber", "recipientComplement", "recipientNeighborhood",
  "recipientCity", "recipientState",
] as const;
export const TRANSPORT_GROUP = ["transportMode", "carrierPlate"] as const;
export const ALL_CONTENT = [...RECIPIENT_GROUP, ...TRANSPORT_GROUP] as const;

export type ContentField = (typeof ALL_CONTENT)[number];
export type RecipientField = (typeof RECIPIENT_GROUP)[number];
export type TransportField = (typeof TRANSPORT_GROUP)[number];

// Quando o pedido traz a pessoa (recipientPartyId), os campos de contato da pessoa contam todos como enviados,
// tenha ela esse contato no cadastro ou não. Não inclui o papel da nota nem a data informada (digitados à parte).
const PERSON_FIELDS: readonly ContentField[] = RECIPIENT_GROUP.filter(
  (field) => field !== "invoiceRecipientRole" && field !== "releaseDateInformed",
);

// Token da leitura: `<uuid da liberação>:<número>`. O id vai junto porque, revogada uma liberação e aberta outra
// no mesmo processo, o número recomeça do 1 e uma aba velha acertaria por acaso.
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:\d+$/i;

export function releaseVersionToken(release: { readonly id: string; readonly contentVersion: number }): string {
  return `${release.id}:${release.contentVersion}`;
}

export function versionRequiredError(): ReleaseError {
  return new ReleaseError(422, "RELEASE_INVALID", "release_version_required", "informe a versão da liberação para gravar esta alteração.");
}

export function releaseReplacedError(): ReleaseError {
  return new ReleaseError(409, "RELEASE_CONFLICT", "release_replaced", "Esta liberação foi encerrada e outra foi aberta. Confira a atual.");
}

// O token que a tela viu, no corpo. Falta e forma errada são conferidas na BORDA (antes de ler o processo):
// a resposta é a mesma para qualquer processo, pátio ou organização.
export function parseExpectedReleaseVersion(body: Record<string, unknown>): string {
  const value = body.expected_version ?? body.expectedVersion;
  const raw = typeof value === "string" ? value.trim() : "";
  if (!TOKEN.test(raw)) throw versionRequiredError();
  return raw;
}

// for-repair/start: na montagem não há versão (a ausência não é erro de borda); presente porém malformada, 422.
export function parseOptionalExpectedReleaseVersion(body: Record<string, unknown>): string | undefined {
  const value = body.expected_version ?? body.expectedVersion;
  if (value === undefined || value === null || value === "") return undefined;
  const raw = typeof value === "string" ? value.trim() : "";
  if (!TOKEN.test(raw)) throw versionRequiredError();
  return raw;
}

export function splitExpectedReleaseVersion(token: string): { readonly releaseId: string; readonly version: number } {
  const index = token.lastIndexOf(":");
  return { releaseId: token.slice(0, index), version: Number(token.slice(index + 1)) };
}

// Visão mínima do release para a conferência (id + versão + carimbos). Memória e Prisma alimentam a mesma forma.
export type VersionedRelease = {
  readonly id: string;
  readonly contentVersion: number;
  readonly fieldVersions: FieldVersions;
};

export type ContentActor = { readonly id?: string; readonly readsPersonal: boolean };

export class ReleaseVersionConflictError extends ReleaseError {
  readonly currentVersion: string;
  constructor(readonly release: ImpoundRelease, readonly changedFields: readonly ContentField[]) {
    super(409, "RELEASE_CONFLICT", "release_version_stale", "Esta liberação foi alterada depois que você abriu a tela. Confira e tente de novo.");
    this.currentVersion = releaseVersionToken(release);
  }
}

// Campos do grupo gravados numa versão MAIOR que a do token (isto é, depois que a pessoa abriu a tela).
// Sem token (chamada interna), devolve vazio. Id diferente → release_replaced; número maior que o atual → 422.
export function staleFields(current: VersionedRelease, expected: string | undefined, group: readonly ContentField[]): readonly ContentField[] {
  if (expected === undefined) return [];
  const { releaseId, version } = splitExpectedReleaseVersion(expected);
  if (releaseId !== current.id) throw releaseReplacedError();
  if (version > current.contentVersion) throw versionRequiredError();
  return group.filter((field) => {
    const stamp = current.fieldVersions[field];
    return stamp !== undefined && stamp.v > version;
  });
}

export function assertReleaseFresh(current: VersionedRelease, expected: string | undefined, group: readonly ContentField[]): void {
  const stale = expected === undefined ? [] : staleFields(current, expected, group);
  if (stale.length) {
    throw new ReleaseVersionConflictError(current as ImpoundRelease, stale);
  }
}

// `null` e `undefined` iguais; datas por getTime().
export function sameValue(left: unknown, right: unknown): boolean {
  if (left == null && right == null) return true;
  if (left == null || right == null) return false;
  if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime();
  return left === right;
}

// Planeja a gravação de um cartão. Devolve null quando NADA muda (ou a gravação é a REPETIÇÃO da própria
// pessoa, resposta perdida reenviada); senão, a nova versão e os carimbos dos campos ENVIADOS.
export function planContentWrite(
  current: ImpoundRelease,
  patch: Record<string, unknown>,
  expected: string | undefined,
  group: readonly ContentField[],
  actor: ContentActor,
): { readonly contentVersion: number; readonly fieldVersions: FieldVersions } | null {
  const sent = group.filter(
    (field) => patch[field] !== undefined || (patch.recipientPartyId !== undefined && PERSON_FIELDS.includes(field)),
  );
  const stale = staleFields(current, expected, group);
  if (stale.length > 0) {
    const mayCompare = actor.readsPersonal || group === TRANSPORT_GROUP;
    const own = stale.every((field) => current.fieldVersions[field]?.by === actor.id);
    // Repetir a própria gravação responde 200 sem gravar SÓ se ninguém mais gravou desde a versão dela, ela pode
    // ler o que compara e nada mudaria. Quem não lê dado pessoal recebe o 409 nos dois casos (certo ou errado).
    if (!(mayCompare && own && sent.every((field) => patch[field] === undefined || sameValue(current[field], patch[field])))) {
      throw new ReleaseVersionConflictError(current, stale);
    }
    return null;
  }
  if (sent.length === 0) return null;
  const contentVersion = current.contentVersion + 1;
  const stamp = { v: contentVersion, by: actor.id ?? null };
  return {
    contentVersion,
    fieldVersions: {
      ...current.fieldVersions,
      ...Object.fromEntries(sent.map((field) => [field, stamp])),
    },
  };
}