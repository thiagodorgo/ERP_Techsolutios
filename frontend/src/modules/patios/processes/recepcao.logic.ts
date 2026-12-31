import { evaluationError, evaluationValues, FUEL_OPTIONS, PLATE_OPTIONS, type EvaluationField } from "./evaluation.logic";
import { entryDateInputValue, entryDateToIso } from "./processes.adapter";
import type { EntrySuggestion, ImpoundStatus, InspectionData, InspectionPhotoPositionDescriptor, InspectionPhotoStage, InspectionView, SignatureStatus } from "./processes.types";
import { newActionId } from "../../../lib/action-id";

// B-FECHA-RECEPCAO-TELA (F1b) — regras puras do painel "Recepção do veículo". O servidor é a autoridade: aqui só se diz o
// que falta (a mesma regra de `hasMinimumIntakeData` e das posições obrigatórias que ele devolve), o que mudou no
// rascunho e a mensagem de cada recusa. Nenhum nome técnico chega à tela: o rótulo da foto é o do servidor.

export type ReceptionField =
  | EvaluationField
  | "inspectedAt"
  | "agentName"
  | "bodyworkState"
  | "paintState"
  | "tiresState"
  | "internalObjects"
  | "missingEquipment"
  | "odometerKm"
  | "observations"
  | "signatureStatus"
  | "signerName";

export type ReceptionValues = Readonly<Record<ReceptionField, string>>;

export type ReceptionFieldSpec = {
  readonly key: ReceptionField;
  readonly label: string;
  readonly bodyKey: string;
  readonly required: boolean;
  readonly maxLength?: number;
  readonly quickAnswer?: string;
  readonly assessment?: true;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly inputMode?: "numeric" | "decimal";
};

export const RECEPTION_FIELDS: readonly ReceptionFieldSpec[] = [
  { key: "inspectedAt", label: "Data e hora da vistoria", bodyKey: "inspected_at", required: true },
  { key: "agentName", label: "Agente da vistoria", bodyKey: "agent_name", required: false, maxLength: 160 },
  { key: "bodyworkState", label: "Lataria", bodyKey: "bodywork_state", required: true, maxLength: 500, quickAnswer: "Sem avarias aparentes" },
  { key: "paintState", label: "Pintura", bodyKey: "paint_state", required: true, maxLength: 500, quickAnswer: "Sem riscos aparentes" },
  { key: "tiresState", label: "Pneus", bodyKey: "tires_state", required: true, maxLength: 500, quickAnswer: "Em bom estado" },
  { key: "internalObjects", label: "Objetos internos", bodyKey: "internal_objects", required: true, maxLength: 2000, quickAnswer: "Nenhum" },
  { key: "missingEquipment", label: "Equipamentos ausentes", bodyKey: "missing_equipment", required: true, maxLength: 2000, quickAnswer: "Nenhum" },
  { key: "odometerKm", label: "Hodômetro (km)", bodyKey: "odometer_km", required: false, maxLength: 12 },
  { key: "signatureStatus", label: "Assinatura do condutor", bodyKey: "signature_status", required: false },
  { key: "signerName", label: "Nome de quem assinou", bodyKey: "signer_name", required: false, maxLength: 160 },
  { key: "observations", label: "Observações", bodyKey: "observations", required: false, maxLength: 2000 },
  { key: "door_count", label: "Quantidade de portas", bodyKey: "door_count", required: false, assessment: true, inputMode: "numeric" },
  { key: "manufacture_year", label: "Ano de fabricação", bodyKey: "manufacture_year", required: false, assessment: true, inputMode: "numeric" },
  { key: "plate_condition", label: "Placa", bodyKey: "plate_condition", required: false, assessment: true, options: PLATE_OPTIONS },
  { key: "fuel_type", label: "Combustível", bodyKey: "fuel_type", required: false, assessment: true, options: FUEL_OPTIONS.map((value) => ({ value, label: value })) },
  { key: "fuel_quantity", label: "Quantidade de combustível (litros)", bodyKey: "fuel_quantity", required: false, assessment: true, inputMode: "decimal" },
  { key: "has_key", label: "Tem chave", bodyKey: "has_key", required: false, assessment: true, options: [{ value: "true", label: "Sim" }, { value: "false", label: "Não" }] },
];

/** Os cinco dados do estado do veículo (a data nasce preenchida e não entra na conta do resumo). */
export const RECEPTION_STATE_FIELDS = RECEPTION_FIELDS.filter((field) => field.quickAnswer !== undefined);

export const SIGNATURE_OPTIONS = [
  { value: "SIGNED", label: "Assinou" },
  { value: "REFUSED", label: "Recusou" },
  { value: "ABSENT", label: "Ausente" },
] as const;

/** A assinatura por extenso na leitura da vistoria: "Ausente" solto, ao lado da situação, parecia falar da vistoria. */
export function signatureSentence(status: SignatureStatus): string {
  return `Assinatura do condutor: ${status === "SIGNED" ? "assinada" : status === "REFUSED" ? "recusada" : "ausente"}`;
}

export const UNKNOWN_PHOTO_POSITION = "Foto de posição não identificada";

/**
 * O nome da posição da foto em TODA a tela da vistoria: o rótulo em português que o servidor manda com a vistoria. O mesmo
 * código existe em mais de uma etapa (Saída, Documentos, Reparos), por isso a etapa entra na busca. Posição que o servidor
 * não descreve ganha um nome legível; o código nunca aparece.
 */
export function photoPositionLabel(positions: readonly InspectionPhotoPositionDescriptor[], code: string | null, stage: InspectionPhotoStage | null = "ENTRY"): string {
  const position = positions.find((item) => item.code === code && (stage === null || item.stage === stage));
  return position?.label.trim() || UNKNOWN_PHOTO_POSITION;
}

/** Hodômetro no formato brasileiro ("45210.5" → "45.210,5"); o que não for número volta como veio. */
export function formatOdometer(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(number) : text;
}

// O que fotografar quando a parte não existe ou não abre (hoje o servidor exige as mesmas posições de todo veículo e não
// confere o conteúdo). A chave só escolhe o texto; nunca aparece na tela. Posição sem texto próprio usa a orientação do servidor.
const PHOTO_HINTS: Readonly<Record<string, string>> = {
  ROOF: "Moto ou veículo sem teto: fotografe o veículo de cima.",
  DASH_PANEL: "Sem chave: fotografe pelo vidro. Reboque: fotografe o lugar onde o painel ficaria.",
  ENGINE: "Não abre: fotografe o capô fechado. Reboque: fotografe o lugar onde o motor ficaria.",
  CHASSIS_ID: "Gravação ilegível: fotografe o lugar onde ela fica.",
  ODOMETER: "Sem chave: fotografe pelo vidro. Reboque: fotografe o lugar onde ele ficaria.",
  INNER_OBJECTS: "Sem chave: fotografe pelo vidro. Moto: fotografe o banco ou o baú.",
  DAMAGES: "Sem avarias: fotografe o veículo inteiro.",
};

export function receptionPhotoHint(code: string, howTo: string): string {
  return PHOTO_HINTS[code] ?? howTo;
}

export function emptyReceptionValues(): ReceptionValues {
  const values = Object.fromEntries(RECEPTION_FIELDS.map((field) => [field.key, ""])) as Record<ReceptionField, string>;
  return { ...values, signatureStatus: "ABSENT" };
}

/** A vistoria do servidor no formato do formulário (data no minuto deste navegador; hodômetro com vírgula). */
export function receptionValuesOf(inspection: InspectionData): ReceptionValues {
  const date = new Date(inspection.inspectedAt);
  return {
    inspectedAt: Number.isNaN(date.getTime()) ? "" : entryDateInputValue(date),
    agentName: inspection.agentName ?? "",
    bodyworkState: inspection.bodyworkState ?? "",
    paintState: inspection.paintState ?? "",
    tiresState: inspection.tiresState ?? "",
    internalObjects: inspection.internalObjects ?? "",
    missingEquipment: inspection.missingEquipment ?? "",
    odometerKm: (inspection.odometerKm ?? "").replace(".", ","),
    observations: inspection.observations ?? "",
    signerName: inspection.signerName ?? "",
    signatureStatus: inspection.signatureStatus,
    ...evaluationValues(inspection),
  };
}

/** "45.210,5", "45210,5" e "45210.5" viram "45210.5"; o que não for número volta null. */
export function parseOdometerInput(value: string): string | null {
  const text = value.trim();
  const thousands = /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(text);
  const normalized = (thousands ? text.replace(/\./g, "") : text).replace(",", ".");
  return /^\d{1,7}(\.\d+)?$/.test(normalized) ? normalized : null;
}

export const ODOMETER_MESSAGE = "Informe o hodômetro com um número, por exemplo 45210,5.";

/** Erro que a tela já sabe apontar antes de enviar. O campo com erro não segue no salvamento; os outros seguem. */
export function receptionFieldError(field: ReceptionField, value: string, now: Date = new Date()): string | null {
  if (field === "odometerKm" && value.trim() && parseOdometerInput(value) === null) return ODOMETER_MESSAGE;
  if (field === "inspectedAt") {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return "Informe a data e a hora da vistoria.";
    if (date.getTime() > now.getTime()) return "A data da vistoria não pode ser no futuro.";
  }
  if (field === "door_count" || field === "manufacture_year" || field === "fuel_quantity") {
    return evaluationError(
      { door_count: "", manufacture_year: "", plate_condition: "", fuel_type: "", fuel_quantity: "", has_key: "", [field]: value },
      { [field]: value },
      now.getUTCFullYear(),
    );
  }
  return null;
}

/**
 * O corpo do salvamento: só o que mudou em relação ao que está gravado. Campo apagado vai como texto VAZIO, que o servidor
 * entende como limpar; `null` ele trata como "não mexer", e o texto antigo voltaria.
 */
export function draftPatch(savedValues: ReceptionValues, currentValues: ReceptionValues, now: Date = new Date(), canAssess = false): Record<string, string> {
  const patch: Record<string, string> = {};
  const saved = trimmed(savedValues);
  const values = trimmed(currentValues);
  for (const { key: field, bodyKey, assessment } of RECEPTION_FIELDS) {
    if (assessment && !canAssess) continue;
    if (values[field] === saved[field]) continue;
    if (receptionFieldError(field, values[field], now)) continue;
    if (field === "inspectedAt") patch[bodyKey] = entryDateToIso(values[field]) ?? "";
    else if (field === "odometerKm") patch[bodyKey] = parseOdometerInput(values[field]) ?? "";
    else patch[bodyKey] = values[field];
  }
  return patch;
}

function trimmed(values: ReceptionValues): Record<ReceptionField, string> {
  return Object.fromEntries(RECEPTION_FIELDS.map(({ key }) => [key, values[key].trim()])) as Record<ReceptionField, string>;
}

/** Campos com texto diferente do gravado, inclusive os que têm erro e por isso não seguem no salvamento. */
export function dirtyFields(saved: ReceptionValues, values: ReceptionValues): ReceptionField[] {
  return RECEPTION_FIELDS.map((field) => field.key).filter((key) => values[key].trim() !== saved[key].trim());
}

export type ReceptionConflicts = Readonly<Partial<Record<ReceptionField, string>>>;

/**
 * Junta o que o servidor tem agora com o que a pessoa digitou. Campo que ela não mexeu assume o valor novo (senão o
 * próximo salvamento devolveria o velho). Campo em que as duas mexeram, com valores diferentes, mantém o digitado e entra
 * em `conflicts` com o valor gravado, para mostrar os dois.
 */
export function mergeServerValues(input: { readonly base: ReceptionValues; readonly server: ReceptionValues; readonly typed: ReceptionValues }): {
  readonly values: ReceptionValues;
  readonly conflicts: ReceptionConflicts;
} {
  const values = { ...input.typed } as Record<ReceptionField, string>;
  const conflicts: Partial<Record<ReceptionField, string>> = {};
  for (const { key } of RECEPTION_FIELDS) {
    const touched = input.typed[key].trim() !== input.base[key].trim();
    if (!touched) values[key] = input.server[key];
    else if (input.server[key].trim() !== input.base[key].trim() && input.server[key].trim() !== input.typed[key].trim()) conflicts[key] = input.server[key];
  }
  return { values, conflicts };
}

export type ReceptionGap = { readonly kind: "field" | "photo"; readonly target: string; readonly label: string };

/** O que ainda falta para concluir, com rótulo em português. `values` = o que está no formulário; sem ele, o gravado. */
export function receptionGaps(view: NonNullable<InspectionView>, values: ReceptionValues = receptionValuesOf(view.inspection)): ReceptionGap[] {
  const gaps: ReceptionGap[] = RECEPTION_FIELDS.filter((field) => field.required && !values[field.key].trim()).map((field) => ({
    kind: "field",
    target: field.key,
    label: field.label,
  }));
  const filled = new Set(view.photos.filter((photo) => photo.stage === "ENTRY" && photo.status !== "invalidated").map((photo) => photo.position));
  for (const code of new Set(view.requiredSets)) {
    if (!filled.has(code)) gaps.push({ kind: "photo", target: code, label: photoPositionLabel(view.positions, code) });
  }
  return gaps;
}

export const PHOTO_REFUSED_MESSAGE = "A foto não foi aceita: use JPG, PNG ou WEBP de até 10 MB.";
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

export function isAcceptedReceptionPhoto(file: { readonly type: string; readonly size: number }): boolean {
  return PHOTO_TYPES.includes(file.type) && file.size <= PHOTO_MAX_BYTES;
}

/** Recusa do servidor → mensagem (pelo motivo estável; nunca o corpo cru). `status` ausente = sem conexão. */
export function receptionErrorMessage(status: number | undefined, reason: string | undefined, missing: readonly string[] = []): string {
  switch (reason) {
    case "entry_draft_conflict":
      return "Outra pessoa alterou esta vistoria. O que você digitou continua aqui. Confira e salve de novo.";
    case "inspection_already_completed":
      return "Esta vistoria já foi concluída. Para mudar algo, use Corrigir vistoria.";
    case "reception_inspection_incomplete":
      return missing.length > 0 ? `Ainda falta: ${missing.join(", ")}.` : "Ainda falta algum dado ou foto. Confira a lista e tente de novo.";
    case "entry_composition_missing":
      return "Registre os itens da entrada ou a isenção antes de ativar a custódia.";
    case "invalid_odometer":
      return ODOMETER_MESSAGE;
    default:
      if (status === 401) return "Sua sessão expirou. Entre de novo para continuar. Seu preenchimento continua aqui.";
      if (status === 403) return "Seu perfil não permite registrar a vistoria.";
      if (status === 404) return "Processo não encontrado.";
      return "Não foi possível salvar. Seu preenchimento continua aqui.";
  }
}

/** A LEITURA da vistoria não voltou: diz se foi recusa do servidor ou falha de conexão, nunca que a vistoria não existe. */
export function receptionReadErrorMessage(status: number | undefined, opening = false): string {
  const untouched = opening ? " Nada foi gravado." : ""; // só a janela, que cria a vistoria ao abrir, precisa dizer isso
  if (status === 401) return "Sua sessão expirou. Entre de novo para ver a vistoria.";
  if (status === 403) return `O servidor não permitiu ler a vistoria com o seu perfil nesta tela.${untouched} Avise o administrador da organização.`;
  return `Não foi possível ler a vistoria.${untouched} Confira a conexão e tente de novo.`;
}

/** O servidor aceitou o pedido e falhou ao guardar: o problema é do sistema, não do arquivo. */
export const PHOTO_STORAGE_MESSAGE = "O sistema não conseguiu guardar a foto. O arquivo não tem problema e continua escolhido aqui. Tente de novo. Se continuar, avise o suporte.";

/** Recusa do envio de foto: tipo, tamanho ou verificação (4xx) × permissão × falha de conexão. */
export function receptionPhotoErrorMessage(status: number | undefined): string {
  if (status === 401 || status === 403) return "Seu perfil não permite enviar fotos.";
  if (status === 404) return "Processo não encontrado.";
  if (status !== undefined && status >= 400 && status < 500) return PHOTO_REFUSED_MESSAGE;
  if (status !== undefined && status >= 500) return PHOTO_STORAGE_MESSAGE;
  return "Não foi possível enviar a foto. Ela continua escolhida aqui.";
}

/**
 * Revisão mandada ao CRIAR a vistoria: não casa com nenhuma existente. Se outra pessoa criou no mesmo instante, o servidor
 * recusa por conflito e a tela lê a dela, em vez de trocar a data da vistoria de quem chegou antes.
 */
export const NEW_DRAFT_REVISION = "vistoria-nova";

export const FIX_FIELD_MESSAGE = "Corrija o campo marcado para salvar o que falta.";

/** Chave de reenvio da foto: a mesma em cada nova tentativa do MESMO arquivo escolhido. */
export function newPhotoActionId(): string {
  return newActionId();
}

// F2 — sugestões da vistoria do app. Pintura e objetos internos não têm item equivalente no app e ficam sem sugestão.
const SUGGESTION_FIELDS = [
  ["bodyworkState", "lataria"],
  ["tiresState", "pneus"],
  ["missingEquipment", "equipamentosAusentes"],
  ["odometerKm", "hodometro"],
  ["observations", "observacoes"],
] as const;

export type FieldSuggestion = {
  /** O texto que o app respondeu, já no formato do campo. */
  readonly value: string;
  /** Por que não dá para copiar (não cabe, não é número); nada é cortado nem convertido às escondidas. */
  readonly blocked: string | null;
};

export function fieldSuggestions(suggestion: EntrySuggestion, values?: ReceptionValues): Readonly<Partial<Record<ReceptionField, FieldSuggestion>>> {
  const result: Partial<Record<ReceptionField, FieldSuggestion>> = {};
  for (const [key, source] of SUGGESTION_FIELDS) {
    if (key === "odometerKm" && suggestion.hodometroOrigem === "coleta" && values?.odometerKm.trim()) continue;
    const raw = suggestion[source]?.trim();
    if (!raw) continue;
    const number = key === "odometerKm" ? parseOdometerInput(raw) : null;
    const value = number === null ? raw : number.replace(".", ",");
    const max = RECEPTION_FIELDS.find((field) => field.key === key)?.maxLength;
    const blocked =
      key === "odometerKm" && number === null
        ? "Não é um número. Digite o hodômetro no campo."
        : max && value.length > max
          ? `Passa do limite do campo (${value.length} de ${max} letras). Digite um resumo.`
          : null;
    result[key] = { value, blocked };
  }
  return result;
}

/** O campo já diz o mesmo que o app? "45210" e "45210,0" são o mesmo hodômetro. */
export function sameAsSuggestion(key: ReceptionField, current: string, suggested: string): boolean {
  if (key === "odometerKm") {
    const a = parseOdometerInput(current);
    const b = parseOdometerInput(suggested);
    if (a !== null && b !== null) return Number(a) === Number(b);
  }
  return current.trim() === suggested.trim();
}

/** Campos vazios que "usar todas" preenche. Campo preenchido nunca entra. */
export function emptyFieldsWithSuggestion(values: ReceptionValues, suggestions: Readonly<Partial<Record<ReceptionField, FieldSuggestion>>>): ReceptionField[] {
  return RECEPTION_FIELDS.map((field) => field.key).filter((key) => !values[key].trim() && suggestions[key] !== undefined && !suggestions[key]?.blocked);
}

export function receiptSection(status: ImpoundStatus): "custodia" | "vistoria" | null {
  if (status === "IN_REMOVAL") return "custodia";
  return status === "RECEPTION" ? "vistoria" : null;
}
