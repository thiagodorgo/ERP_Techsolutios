// B-LEILAO-ENVIO-E-RETORNO FA1 — porta única de LEITURA das fotos do sistema antigo presas a um processo de custódia
// (`historical_attachments`). Três usos: o dossiê, o pacote do leiloeiro (L3) e a confirmação da vistoria antiga (LV).
//
// - A carga grava foto e documento com o MESMO papel (`piece_role = photo`): o que os separa é a etapa e a posição. Por
//   isso a porta decide por lista FECHADA de etapa e posição; o que não está nela não sai, nem como "não disponível".
// - Original e derivada são a mesma foto em duas linhas: sai uma só.
// - Toda foto permitida é listada com o estado; só a conferida (integridade e conteúdo) abre.
// - Nada de caminho, chave, provedor, marca do arquivo ou organização na resposta.

import type { HistoricalAttachment } from "@prisma/client";

import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { sniffMimeType } from "../evidence/content-sniff.js";
import {
  AUXILIARY_PHOTO_POSITIONS,
  ENTRY_PHOTO_POSITIONS,
  EXIT_PHOTO_POSITIONS,
  PHOTO_STAGES,
  type PhotoStage,
} from "../impound/impound.intake.types.js";
import {
  isVerifiedAttachment,
  LegacyArchiveError,
  legacyArchiveNotFound,
  readVerifiedAttachmentFile,
  type LegacyArchiveStorageReader,
} from "./legacy-archive.service.js";

/** Quem lê. Obrigatório em toda chamada: o pacote sai da organização e leva só as fotos de entrada. */
export type LegacyProcessPhotoUse = "dossier" | "auction_package";

const EXIT_VEHICLE_POSITIONS = EXIT_PHOTO_POSITIONS.filter((position) => position !== "RELEASE_DOCUMENT");
const ALLOWED_POSITIONS: Readonly<Record<LegacyProcessPhotoUse, Readonly<Partial<Record<PhotoStage, readonly string[]>>>>> = {
  dossier: { ENTRY: ENTRY_PHOTO_POSITIONS, EXIT: EXIT_VEHICLE_POSITIONS, REPAIRS: AUXILIARY_PHOTO_POSITIONS },
  auction_package: { ENTRY: ENTRY_PHOTO_POSITIONS },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export type LegacyProcessPhoto = {
  readonly id: string;
  readonly stage: PhotoStage;
  readonly position: string;
  readonly available: boolean;
};
export type LegacyProcessPhotoFile = { readonly body: Buffer; readonly fileName: string; readonly sizeBytes: number };
export type LegacyPhotoProcess = { readonly id: string; readonly yardId: string | null; readonly profileId: string };

export interface LegacyProcessPhotoReader {
  findPhotoProcess(tenantId: string, processId: string): Promise<LegacyPhotoProcess | null>;
  listProcessAttachments(tenantId: string, processId: string): Promise<readonly HistoricalAttachment[]>;
}

type PlacedPhoto = { readonly row: HistoricalAttachment; readonly stage: PhotoStage; readonly position: string };

/** A porta. Quem chama já conferiu a organização e o alcance do processo (a rota abaixo; na L3, o lote). */
export class LegacyProcessPhotoGateway {
  constructor(
    private readonly reader: LegacyProcessPhotoReader,
    private readonly getStorageObject?: LegacyArchiveStorageReader,
  ) {}

  async listServableProcessPhotos(tenantId: string, processId: string, use: LegacyProcessPhotoUse): Promise<readonly LegacyProcessPhoto[]> {
    const groups = await this.loadPhotoGroups(tenantId, processId, use);
    const listed: Array<{ photo: PlacedPhoto; available: boolean }> = [];
    for (const group of groups) {
      const preferred = group[0]!;
      const usable = use === "dossier" ? (await this.findReadablePhoto(tenantId, group, use))?.photo
        : group.find(({ row }) => isServablePhoto(row));
      listed.push({ photo: usable ?? preferred, available: usable !== undefined });
    }
    return listed.sort((left, right) => comparePhotos(left.photo, right.photo))
      .map(({ photo: { row, stage, position }, available }) => ({ id: row.id, stage, position, available }));
  }

  async openServableProcessPhoto(tenantId: string, processId: string, photoId: string, use: LegacyProcessPhotoUse): Promise<LegacyProcessPhotoFile> {
    const wanted = photoId.toLowerCase();
    const groups = await this.loadPhotoGroups(tenantId, processId, use);
    for (const group of groups) {
      const index = group.findIndex(({ row }) => row.id === wanted);
      if (index < 0) continue;
      const { row } = group[index]!;
      if (!isServablePhoto(row)) break;
      if (index > 0 && (use !== "dossier" || await this.findReadablePhoto(tenantId, group.slice(0, index), use))) break;
      return this.readPhoto(tenantId, row);
    }
    throw legacyArchiveNotFound();
  }

  async *readAuctionPackagePhotos(tenantId: string, processId: string): AsyncGenerator<LegacyProcessPhotoFile> {
    const groups = await this.loadPhotoGroups(tenantId, processId, "auction_package");
    for (const group of [...groups].sort((left, right) => comparePhotos(left[0]!, right[0]!))) {
      const selected = await this.findReadablePhoto(tenantId, group, "auction_package");
      if (selected) yield selected.file;
    }
  }

  private async findReadablePhoto(
    tenantId: string,
    group: readonly PlacedPhoto[],
    use: LegacyProcessPhotoUse,
  ): Promise<{ photo: PlacedPhoto; file: LegacyProcessPhotoFile } | undefined> {
    for (const photo of group) {
      if (!isServablePhoto(photo.row)) continue;
      try {
        return { photo, file: await this.readPhoto(tenantId, photo.row) };
      } catch (error) {
        if (!(error instanceof LegacyArchiveError)) throw error;
        if (error.reason === "not_found") continue;
        if (use === "dossier" && error.reason === "storage_unavailable") continue;
        throw error;
      }
    }
    return undefined;
  }

  private async readPhoto(tenantId: string, row: HistoricalAttachment): Promise<LegacyProcessPhotoFile> {
    const body = await readVerifiedAttachmentFile(tenantId, row, this.getStorageObject);
    // O tipo vem dos bytes: um documento guardado no lugar de uma foto não sai por aqui.
    const extension = IMAGE_EXTENSIONS[sniffMimeType(body) ?? ""];
    if (!extension) throw legacyArchiveNotFound();
    return { body, fileName: `foto-sistema-antigo-${row.id}.${extension}`, sizeBytes: body.length };
  }

  private async loadPhotoGroups(tenantId: string, processId: string, use: LegacyProcessPhotoUse): Promise<readonly PlacedPhoto[][]> {
    if (!UUID.test(processId)) return [];
    const rows = await this.reader.listProcessAttachments(tenantId, processId);
    return photoGroups(rows, use);
  }
}

/** Leitura pelo dossiê: organização e alcance do ator antes da porta, com o mesmo recorte das fotos de hoje. */
export class LegacyProcessPhotoService {
  constructor(
    private readonly reader: LegacyProcessPhotoReader,
    private readonly gateway: LegacyProcessPhotoGateway,
    private readonly accessScopes: UserAccessScopeReader,
  ) {}

  async list(actor: { readonly userId: string; readonly tenantId: string }, processId: string): Promise<readonly LegacyProcessPhoto[]> {
    const process = await this.requireProcess(actor, processId);
    return this.gateway.listServableProcessPhotos(actor.tenantId, process.id, "dossier");
  }

  async open(actor: { readonly userId: string; readonly tenantId: string }, processId: string, photoId: string): Promise<LegacyProcessPhotoFile> {
    const process = await this.requireProcess(actor, processId);
    return this.gateway.openServableProcessPhoto(actor.tenantId, process.id, photoId, "dossier");
  }

  // Outro pátio, outra organização, id inexistente ou malformado: a mesma resposta.
  private async requireProcess(actor: { readonly userId: string; readonly tenantId: string }, processId: string): Promise<LegacyPhotoProcess> {
    const process = UUID.test(processId) ? await this.reader.findPhotoProcess(actor.tenantId, processId) : null;
    if (!process) throw legacyArchiveNotFound();
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, { yardId: process.yardId, authorityId: process.profileId })) throw legacyArchiveNotFound();
    return process;
  }
}

function isServablePhoto(row: HistoricalAttachment): boolean {
  return isVerifiedAttachment(row) && (row.content_type === null || row.content_type in IMAGE_EXTENSIONS);
}

function placeAllowedPhoto(row: HistoricalAttachment, use: LegacyProcessPhotoUse): PlacedPhoto | null {
  const stage = PHOTO_STAGES.find((candidate) => candidate === row.stage);
  if (!stage || row.position === null) return null;
  if (!ALLOWED_POSITIONS[use][stage]?.includes(row.position)) return null;
  return { row, stage, position: row.position };
}

// Duas linhas da mesma origem (original e derivada) são uma foto. Fica a que abre; entre duas que abrem, a original.
// Se uma delas está em etapa ou posição fora da lista, a foto inteira fica de fora: a dúvida não vira foto de veículo.
function photoGroups(rows: readonly HistoricalAttachment[], use: LegacyProcessPhotoUse): PlacedPhoto[][] {
  const groups = new Map<string, PlacedPhoto[]>();
  const refused = new Set<string>();
  for (const row of rows) {
    if (row.piece_role !== "photo") continue;
    const origin = JSON.stringify([row.source_system, row.source_table, row.source_key, row.source_column]);
    const placed = placeAllowedPhoto(row, use);
    if (!placed) {
      if (row.stage !== null) refused.add(origin);
      continue;
    }
    const group = groups.get(origin) ?? [];
    group.push(placed);
    groups.set(origin, group);
  }
  return [...groups].flatMap(([origin, group]) => refused.has(origin) ? []
    : [group.sort((left, right) => preference(left.row) - preference(right.row))]);
}

function preference(row: HistoricalAttachment): number {
  return (isServablePhoto(row) ? 0 : 2) + (row.variant === "derivative" ? 1 : 0);
}

// Etapa, posição e origem. O id desempata, para a ordem ser sempre a mesma.
function comparePhotos(left: PlacedPhoto, right: PlacedPhoto): number {
  const positions: readonly string[] = ALLOWED_POSITIONS.dossier[left.stage] ?? [];
  return (
    PHOTO_STAGES.indexOf(left.stage) - PHOTO_STAGES.indexOf(right.stage) ||
    positions.indexOf(left.position) - positions.indexOf(right.position) ||
    compareText(left.row.source_table, right.row.source_table) ||
    compareText(left.row.source_key, right.row.source_key) ||
    compareText(left.row.source_column, right.row.source_column) ||
    compareText(left.row.id, right.row.id)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export async function createDefaultLegacyProcessPhotoService(): Promise<LegacyProcessPhotoService> {
  const [{ prisma }, { RlsUserAccessScopeRepository }, { PrismaLegacyArchiveReadRepository }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
    import("./legacy-archive-prisma.repository.js"),
  ]);
  const reader = new PrismaLegacyArchiveReadRepository(prisma);
  return new LegacyProcessPhotoService(reader, new LegacyProcessPhotoGateway(reader), new RlsUserAccessScopeRepository(prisma));
}
