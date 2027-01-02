// Ω5P PR-08a — Processos de custódia (console do operador). Lista + dossiê (timeline/selo de integridade/
// vistoria) + movimentação de vaga. Consome os módulos backend `impound` (PR-05), recepção/vistoria (PR-06),
// `yard` (PR-01). A UI NÃO reimplementa regra (FSM, cadeia de hash, ocupação I1 vivem no backend) — molda/exibe
// e delega ao 403/409/422. Neutralidade white-label: "Processo de custódia / Autoridade solicitante / Órgão /
// Pátio / Vaga / Vistoria / Bloqueio judicial", NUNCA "polícia" nem termo técnico ("tenant"). §allowlist:
// tenant_id NUNCA é dado renderizado; prevHash/hash/headHash são PROVA (exibíveis, truncados p/ leitura).

// Enums em inglês (código/claims); rótulo PT-BR vem do backend em *Label (a UI reusa, não recria). App-validados.
export type ImpoundStatus =
  | "IN_REMOVAL"
  | "RECEPTION"
  | "ACTIVE_CUSTODY"
  | "RELEASE_IN_PROGRESS"
  | "RELEASED_FOR_REPAIR"
  | "RELEASED"
  | "AUCTION_ELIGIBLE"
  | "AUCTION_PREP"
  | "LOTTED"
  | "AUCTIONED"
  | "AUCTION_CLOSED"
  | "DIRECT_RECYCLING"
  | "JUDICIAL_HOLD"
  | "CLOSED"
  | "TRANSFERRED_OUT"
  | "RELEASED_BY_COURT"
  // B-LEG-M01-05 (05c) — processo anulado (05a); o servidor devolve o rótulo "Anulado".
  | "CANCELLED";

export type CustodyEventType =
  | "RECEPTION"
  | "INSPECTION"
  | "SPOT_ASSIGNED"
  | "SPOT_MOVED"
  | "YARD_TRANSFER"
  | "PHOTO_SET"
  | "CHARGE_ACCRUAL"
  | "NOTIFICATION"
  | "STATUS_CHANGE"
  | "RELEASE"
  | "RELEASE_APPROVAL_UNDONE"
  | "SETTLEMENT_REVERSAL"
  | "AUCTION_PREP"
  | "AUCTION_LOTTED"
  | "AUCTION_SOLD"
  | "AUCTION_CLOSED"
  | "ADJUSTMENT";

export type SignatureStatus = "SIGNED" | "REFUSED" | "ABSENT";

// Item da lista (subconjunto exposto por GET /impound-processes — impound.dto.ts toImpoundProcessListDto).
export type ProcessListItem = {
  readonly id: string;
  readonly vehiclePlate: string | null;
  // B-LEG-M01-02 — colunas do velho. Chassi/fabricante/modelo/cor vêm do processo; "Saída" (`releasedAt`) e "Ent."
  // (`entryCount`, passagens do veículo na organização) vêm da lista do servidor. Lacre fica no M01-04; tipo e
  // documento de remoção pertencem ao M01-03.
  readonly vehicleChassis: string | null;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly vehicleTypeId?: string | null;
  readonly vehicleTypeName?: string | null;
  readonly removalDocumentNumber?: string | null;
  readonly ownerDisplayName?: string | null;
  readonly financialInstitutionId: string | null;
  readonly financialInstitutionName: string | null;
  readonly vehicleUnidentified: boolean;
  readonly yardId: string | null;
  /** Nome do pátio do próprio processo: quem lê o processo o recebe sem ler o cadastro de Pátios. */
  readonly yardName?: string | null;
  // B-LEG-M12-12b — setor/filial e UOP da entrada, com os nomes que o servidor resolve (lista e detalhe).
  readonly branchId?: string | null;
  readonly branchName?: string | null;
  readonly uopId?: string | null;
  readonly uopName?: string | null;
  readonly sealNumber?: string | null;
  // B-LEG-M01-04 (04b) — motivos EM TEXTO das restrições ativas (A4 da 04a). Vetor vazio = nada registrado no sistema,
  // NUNCA "sem restrição" (T-03). A lista não traz o número do processo judicial (A9): ele fica só na ficha.
  readonly restrictionAlerts?: readonly RestrictionAlert[];
  readonly profileId: string;
  readonly status: ImpoundStatus;
  readonly statusLabel: string;
  readonly enteredAt: string | null;
  // B-LEG-M12-12C — data de entrada INFORMADA na criação; vira a entrada no pátio quando a recepção confirma.
  readonly declaredEnteredAt?: string | null;
  // Só a lista (GET /impound-processes) traz estas duas; o detalhe não.
  readonly releasedAt?: string | null;
  readonly entryCount?: number | null;
  readonly frozenAt: string | null;
  readonly originAuthority: string;
  readonly custodySeqHead: number;
  readonly createdAt: string;
  // B-LEG-M01-01 (fatia 01c) — só nas filas de saída (R/O): o resumo do ato de saída, se o termo judicial já foi
  // emitido e a passagem de origem. Fora delas o servidor manda `exit: null`.
  readonly exit?: ProcessExitSummary | null;
  readonly termIssued?: boolean;
  readonly originProcessId?: string | null;
  // B-APP-PONTA-A-PONTA FP-5 — a entrega pelo guincho; null sem OS concluída. Só a lista traz.
  readonly delivery?: ProcessDelivery | null;
  // FP-7 — a última pendência registrada no recebimento. Só a fila "Chegou, aguardando recebimento" traz.
  readonly receptionPending?: ProcessReceptionPending | null;
  // B-LEG-M07-02 (02c) — resumo da nota de serviço que a lista do servidor traz para liberados.
  readonly nfse?: import("./nfse-list").ProcessNfse | null;
};

/** Informativo: não bloqueia o recebimento, não é situação nova e não substitui documento. */
export type ProcessReceptionPending = {
  readonly reason: string;
  readonly actorName: string | null;
  readonly recordedAt: string;
};

/** Quando e quem entregou o veículo no pátio. NUNCA é a entrada (`enteredAt`) nem o início das diárias. */
export type ProcessDelivery = {
  readonly deliveredAt: string | null;
  readonly deliveredByName: string | null;
};

// ─────────────── B-LEG-M01-01 (fatia 01c) — saídas sem retirada pelo proprietário (filas R e O) ───────────────

export type ProcessExitKind = "OTHER_DESTINATION" | "JUDICIAL";
export type ProcessExitDestinationType = "AUTHORITY" | "SAME_TENANT_YARD" | "REPAIR" | "THEFT_REPORT" | "OTHER";

/**
 * Resumo do ato de saída na linha da fila (toExitSummaryDto). Furto chega protegido: `destinationType` null, rótulo
 * "Destino restrito", sem motivo. O número do processo judicial só desce para quem vê as ordens judiciais.
 */
export type ProcessExitSummary = {
  readonly kind: ProcessExitKind;
  readonly destinationType: ProcessExitDestinationType | null;
  readonly destinationLabel: string;
  readonly exitAt: string;
  readonly reason: string | null;
  readonly courtCaseNumber: string | null;
  readonly courtName?: string | null;
  readonly officerName?: string | null;
  readonly orderReference?: string | null;
  /** Ausente quando o perfil não vê valores. */
  readonly debtOpenAmount?: string | null;
};

/** Uma barra de agregado do servidor (chave, rótulo e contagem, todos vindos de lá). */
export type ExitAggregateBucket = {
  readonly key: string;
  readonly label: string;
  readonly count: number;
};

export type ExitMonthlyPoint = {
  readonly month: string;
  readonly otherDestinations: number;
  readonly judicial: number;
};

/** GET /impound-processes/exit-aggregates — números da fila calculados no servidor (a tela não soma). */
export type ExitAggregates = {
  readonly total: number;
  readonly monthlySeries: readonly ExitMonthlyPoint[];
  readonly byDestination: readonly ExitAggregateBucket[];
  readonly byYardDays: readonly ExitAggregateBucket[];
  readonly byCourt: readonly ExitAggregateBucket[];
  readonly byYard: readonly ExitAggregateBucket[];
  readonly trend: { readonly current: number; readonly previous: number; readonly delta: number; readonly direction: "up" | "down" | "stable" };
  readonly periodStart: string;
  readonly periodEnd: string;
};

export type ExitQueue = "other_destinations" | "judicial";

/** O ato de saída devolvido pelo POST (toProcessExitDto). Os campos judiciais só vêm no ato judicial. */
export type ProcessExitAct = {
  /** Documento que sustentou a saída, quando a ficha o devolve. */
  readonly document?: CustodyDocumentOption | null;
  /** A leitura não trouxe o débito (quem lê não vê cobrança): a linha some, nunca vira zero. */
  readonly debtHidden?: boolean;
  readonly id: string;
  readonly processId: string;
  readonly kind: ProcessExitKind;
  readonly destinationType: ProcessExitDestinationType | null;
  readonly destinationLabel: string;
  readonly destinationRef: string | null;
  readonly destinationYardId: string | null;
  readonly exitAt: string;
  readonly recordedAt: string;
  readonly reason: string | null;
  readonly courtCaseNumber: string | null;
  readonly courtName: string | null;
  readonly officerName: string | null;
  readonly orderReference: string | null;
  /** B-SAIDA-JUDICIAL-MANDADO — id do mandado anexado, como o servidor devolveu; null = ato antigo "sem mandado". */
  readonly orderDocumentId: string | null;
  /** Débito em aberto na saída, como o SERVIDOR o devolveu (texto decimal). A tela não calcula nem altera. */
  readonly debtOpenAmount: string | null;
  readonly termDocumentId: string | null;
  /** O que o documento que autoriza a saída é (só na saída para outro destino). */
  readonly authorizationDocumentKind: ExitDocumentKind | null;
};

/** O que o documento que autoriza a saída é, declarado por quem registra. Boa parte do servidor: "boletim só lem furto". */
export type ExitDocumentKind = "RELEASE_DOCUMENT" | "WRITTEN_ORDER" | "POLICE_REPORT";

/** Documento guardado do veículo (ofício/mandado) oferecido para escolher na saída; o tipo vem do metadado do anexo. */
export type CustodyDocumentOption = {
  readonly id: string;
  readonly documentType: "oficio" | "mandado" | null;
  readonly fileName: string | null;
  readonly uploadedAt: string;
  readonly uploadedByName: string | null;
};

export type OtherDestinationExitInput = {
  readonly destinationType: ProcessExitDestinationType;
  readonly destinationRef?: string;
  readonly destinationYardId?: string;
  readonly destinationSpotId?: string;
  /** ISO 8601. */
  readonly exitAt: string;
  readonly reason: string;
  /** Documento guardado do veículo + o que ele é + número + quem mandou/delegacia. O servidor confere o resto. */
  readonly documentId: string;
  readonly documentKind: ExitDocumentKind;
  readonly authorityReference: string;
  readonly issuerName?: string;
  readonly issuerBody?: string;
  readonly samePersonReason?: string;
  /** Débito que a tela mostrou antes de confirmar; o servidor recusa se o apurado for outro. */
  readonly confirmedDebtAmount?: string;
};

/** Troca de pátio em andamento (GET …/yard-transfers e `yardTransfer` da ficha). O servidor não manda dívida nela. */
export type YardTransferView = {
  readonly id: string;
  readonly processId: string;
  readonly vehiclePlate: string | null;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly fromYardId: string;
  readonly fromYardName: string;
  readonly toYardId: string;
  readonly toYardName: string;
  readonly toSpotId: string;
  readonly toSpotCode: string;
  readonly authorizedByName: string | null;
  readonly startedAt: string;
};

/** Um pátio para onde o servidor aceita levar o veículo, só com as vagas livres. */
export type YardTransferOption = {
  readonly id: string;
  readonly name: string;
  readonly spots: readonly { readonly id: string; readonly code: string; readonly vehicleClassLabel: string; readonly covered: boolean }[];
};

/** O que a rota de saída devolve quando o destino é outro pátio da empresa: a troca, sem ato de saída. */
export type YardTransferStarted = { readonly id: string; readonly processId: string };

export type JudicialExitInput = {
  readonly courtCaseNumber: string;
  readonly courtName: string;
  readonly officerName: string;
  readonly officerFunctionalId: string;
  readonly orderReference: string;
  /** B-SAIDA-JUDICIAL-MANDADO — id do mandado guardado desta passagem. */
  readonly documentId: string;
  /** ISO 8601. */
  readonly exitAt: string;
  /** Débito que a tela mostrou antes de confirmar; o servidor recusa se o apurado for outro. */
  readonly confirmedDebtAmount?: string;
};

// Detalhe completo (GET /impound-processes/:id — impound.dto.ts toImpoundProcessDto).
export type ProcessDetail = ProcessListItem & {
  // B-LEG-M09-06 — prestador, guincheiro e credencial da autoridade da remoção; só no detalhe.
  readonly supplierId?: string | null;
  readonly towDriverId?: string | null;
  readonly authorityCredentialId?: string | null;
  /** Documentos desta passagem para quem registra a saída; ausente = sem acesso (nunca "nenhum documento"). */
  readonly exitDocuments?: readonly CustodyDocumentOption[];
  /** Ato de saída gravado, só para quem já o vê. */
  readonly exitAct?: ProcessExitAct;
  /** Só existe com uma troca de pátio aberta. */
  readonly yardTransfer?: YardTransferView;
  /** Vaga que o veículo ocupa: `null` = sem vaga; ausente = o servidor não informou (não se sabe). */
  readonly currentSpot?: { readonly id: string; readonly code: string } | null;
  /** Leilão a que o veículo está ligado, só no detalhe; `lotId` é o que a retirada usa. */
  readonly activeAuctionEvent?: ProcessAuctionLink | null;
  readonly vehicleChassis: string | null;
  readonly vehicleRenavam: string | null;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly vehicleYear: number | null;
  readonly unidentifiedReason: string | null;
  readonly originAgentName: string | null;
  readonly authorityCaseNumber: string | null;
  readonly incidentReportNumber: string | null;
  readonly legalBasis: string | null;
  readonly serviceOrderId: string | null;
  readonly custodyHashHead: string | null;
  readonly updatedAt: string;
  // B-LEG-M12-12b — dados da remoção manual (paridade com a aba Dados do Veículo do sistema velho).
  readonly engineNumber?: string | null;
  readonly driverName?: string | null;
  readonly removalCalledTime?: string | null;
  readonly removalArrivalTime?: string | null;
  readonly removalDistanceKm?: string | null;
  readonly removalOriginCity?: string | null;
  readonly removalDestinationCity?: string | null;
  // B-LEG-M01-03 (aceite 017 / ENDERECO-E-CEP) — proprietário, endereço e motorista do contrato REST do detalhe.
  // Opcionais no tipo para não quebrar os fixtures existentes; o adaptador os preenche a partir do DTO do detalhe.
  readonly ownerName?: string | null;
  readonly ownerAddress?: ProcessOwnerAddress | null;
  // B-CORRECAO-DEPOIS-DA-SAIDA — entrada corrigida depois do encerramento: a cobrança segue pela data de billingEnteredAt.
  readonly entryRecordOnly?: boolean;
  readonly billingEnteredAt?: string | null;
  // B-LEG-M01-04 (04b) — restrições legais (ativas e encerradas) e perfil operacional do dossiê (A5 da 04a, aditivo).
  readonly legalRestrictions?: readonly LegalRestriction[];
  readonly operationalProfile?: OperationalProfile | null;
  readonly regimeEntryCompositionRequired: boolean;
  /** FP-7: o servidor diz se quem está lendo pode registrar a pendência do recebimento. */
  readonly canConfirmReceptionDocuments?: boolean;
  readonly canRegisterReceptionPending?: boolean;
  readonly canReceiveVehicle?: boolean;
};

export type ProcessAuctionLink = { readonly id: string | null; readonly name: string | null; readonly lotId: string | null };

// B-LEG-M01-04 — tipos de restrição legal (espelham LEGAL_RESTRICTION_TYPES do backend, impound.types.ts).
export type LegalRestrictionType = "RENAJUD" | "FINANCING" | "THEFT" | "BLOCK" | "JUDICIAL_CASE";

// Filtro de restrição da lista: vazio = sem filtro; "ANY" = pelo menos uma restrição ativa (04b-0); ou um tipo. Sem
// variante negativa: lista vazia não prova ausência de restrição (E7).
export type ProcessRestrictionFilter = "" | "ANY" | LegalRestrictionType;

export type RestrictionAlert = {
  readonly type: string;
  readonly typeLabel: string;
  readonly reason: string;
};

// Restrição do dossiê (toLegalRestrictionDto). `caseNumber` só existe na superfície autenticada da ficha (A9/E6).
export type LegalRestriction = {
  readonly id: string;
  readonly type: string;
  readonly typeLabel: string;
  readonly reason: string;
  readonly origin: string;
  readonly originLabel: string;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly caseNumber: string | null;
};

// Perfil operacional (toOperationalProfileDto): valores como o servidor os devolve (texto decimal). Ausente = null,
// que a tela mostra como "Não informado", nunca zero.
export type OperationalProfile = {
  readonly removalKm: string | null;
  readonly removalPlatformType: string | null;
  /** Ausente (undefined) = o perfil não pode ver valores; null = não informado. */
  readonly declaredVehicleValue?: string | null;
  readonly updatedAt: string | null;
};

// B-LEG-M12-12b — setores e UOPs do recorte do usuário (GET /impound-processes/branch-options), com os padrões que
// o servidor herdaria na entrada. Só id, nome e tipo.
export type ProcessBranchOption = { readonly id: string; readonly name: string };
export type ProcessBranchOptions = {
  readonly sectors: readonly ProcessBranchOption[];
  // Unidades de Órgãos e unidades que valem para o pátio.
  readonly uops: readonly ProcessBranchOption[];
  // UOPs do cadastro de Filiais, usadas pelos processos antigos: só o filtro da lista as oferece.
  readonly formerUops?: readonly ProcessBranchOption[];
  readonly defaultBranchId: string | null;
  readonly defaultUopId: string | null;
};

// Aviso que a criação devolve junto do processo (ex.: sem tarifa vigente para a filial e a categoria).
export type ProcessCreateWarning = { readonly code: string; readonly message: string };
export type ProcessCreateResult = { readonly process: ProcessDetail | null; readonly warnings: readonly ProcessCreateWarning[]; readonly replayed: boolean };

// Evento da cadeia de custódia (I2) — hashes/seq/prev_hash são PROVA (exibíveis). payload = dado do evento.
export type CustodyEventItem = {
  readonly id: string;
  readonly seq: number;
  readonly type: CustodyEventType;
  readonly typeLabel: string;
  readonly payload: Record<string, unknown> | null;
  readonly occurredAt: string;
  readonly actorId: string | null;
  readonly prevHash: string | null;
  readonly hash: string | null;
  readonly createdAt: string;
  readonly approvalUndo?: ApprovalUndoEntry;
};

// B-AUTORIZACAO-INTERNA-DESFAZER — a autorização da saída que foi desfeita. Os motivos vêm vazios para quem só consulta.
export type ApprovalUndoEntry = {
  readonly approvedByName: string | null;
  readonly approvedAt: string | null;
  readonly authorityReference: string | null;
  readonly documentType: string | null;
  readonly documentUploadedAt: string | null;
  readonly undoneByName: string | null;
  readonly reason: string | null;
  readonly samePersonReason: string | null;
};

// Verificação da cadeia (I2): valid=cadeia íntegra; brokenAt=seq do evento onde a adulteração foi detectada.
export type VerifyResult = {
  readonly processId: string;
  readonly valid: boolean;
  readonly eventCount: number;
  readonly headHash: string | null;
  readonly brokenAt: number | null;
  readonly checkedAt: string;
};

export type InspectionPhotoStage = "ENTRY" | "EXIT" | "DOCUMENTS" | "REPAIRS";

export type InspectionPhotoStageDescriptor = {
  readonly code: InspectionPhotoStage;
  readonly label: string;
};

export type InspectionPhotoPositionDescriptor = {
  readonly stage: InspectionPhotoStage;
  readonly code: string;
  readonly label: string;
  readonly howTo: string;
  readonly recommended: boolean;
  readonly compareKey: string | null;
};

// Vistoria de recepção (art. 14 §1º). §2.8: fileUrl é o único link de mídia (console autenticado).
export type InspectionPhotoItem = {
  readonly id: string;
  readonly presentationId?: string;
  readonly stage: InspectionPhotoStage | null;
  readonly position: string | null;
  readonly set: string;
  readonly fileUrl: string;
  readonly status: string;
  readonly createdAt: string;
  readonly uploadedByName: string | null;
  readonly duplicate: boolean;
};

export type InspectionPhotoHistoryItem = InspectionPhotoItem & {
  readonly invalidatedReason: string | null;
  readonly invalidatedBy: string | null;
  readonly invalidatedByName: string | null;
  readonly invalidatedAt: string | null;
};

export type RepairPresentationPage = {
  readonly items: readonly { readonly id: string; readonly processId: string; readonly open: boolean }[];
  readonly total: number;
};

export type InspectionData = {
  readonly id: string;
  readonly processId: string;
  readonly inspectedAt: string;
  readonly agentName: string | null;
  readonly bodyworkState: string | null;
  readonly paintState: string | null;
  readonly tiresState: string | null;
  readonly internalObjects: string | null;
  readonly missingEquipment: string | null;
  readonly odometerKm: string | null;
  // B-LEG-M02-13b — Ficha de Avaliação (opcionais; o servidor devolve `null` quando não preenchido).
  readonly doorCount?: number | null;
  readonly manufactureYear?: number | null;
  readonly plateCondition?: string | null;
  readonly fuelType?: string | null;
  readonly fuelQuantity?: string | null;
  readonly hasKey?: boolean | null;
  readonly observations: string | null;
  readonly signerName: string | null;
  readonly signatureStatus: SignatureStatus;
  readonly signatureStatusLabel: string;
  readonly signedAt: string | null;
  readonly completedAt: string | null;
};

// null quando não há vistoria registrada (404 IMPOUND_INSPECTION_NOT_FOUND → EmptyState honesto).
/** F2 — o que a vistoria de entrada feita no app sugere para cada campo; `null` = o app não respondeu esse campo. */
export type EntrySuggestion = {
  readonly hodometroOrigem?: "coleta";
  readonly pneus: string | null;
  readonly equipamentosAusentes: string | null;
  readonly lataria: string | null;
  readonly hodometro: string | null;
  readonly observacoes: string | null;
  readonly origin: { readonly completedAt: string | null; readonly responsibleName: string | null };
};

export type InspectionView = {
  readonly inspection: InspectionData;
  readonly photos: InspectionPhotoItem[];
  readonly requiredSets: string[];
  readonly complete: boolean;
  readonly stages: InspectionPhotoStageDescriptor[];
  readonly positions: InspectionPhotoPositionDescriptor[];
  // B-FECHA-RECEPCAO-TELA — valor opaco do rascunho, devolvido em `expected_draft_revision` ao salvar; ausente = não mandar.
  readonly draftRevision?: string;
} | null;

/** A vistoria gravada por um salvamento ou pela conclusão, com a revisão nova do rascunho. */
export type InspectionDraftResult = {
  readonly inspection: InspectionData;
  readonly draftRevision?: string;
};

export type ProcessesPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type ProcessesSource = "api" | "mock" | "fallback";

export type ProcessesData = {
  readonly items: ProcessListItem[];
  readonly pagination: ProcessesPagination;
  readonly source: ProcessesSource;
  readonly fallbackReason?: string;
  // B-LEG-M01-04 (04b) — status HTTP da falha (401/403 → "acesso não permitido"); ausente quando não houve resposta.
  readonly fallbackStatus?: number;
};

// Filtro de estado da dense-list ("all" ou um dos 14 estados). Vocabulário PT-BR vem do backend em statusLabel.
export type ProcessStatusFilter = "all" | ImpoundStatus;

// "awaiting_receipt" (FP-5) — entregue no pátio pelo guincho (OS concluída) e ainda sem o recebimento concluído.
export type ImpoundQueueFilter = "all" | "in_yard" | "released" | "awaiting_receipt" | ExitQueue;

export type ProcessesFilters = {
  readonly personGap?: PersonGap;
  readonly status: ProcessStatusFilter;
  readonly yardId: string;
  // B-LEG-M12-12b — filtro por setor/filial da entrada.
  readonly branchId?: string;
  // B-LEG-M09-06 — UOP da entrada (vai ao servidor como uop_id).
  readonly uopId?: string;
  // B-LEG-M09-06 — quem fez a remoção (supplier_id e tow_driver_id).
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly vehicleTypeId?: string;
  readonly financialInstitutionId?: string;
  readonly financed?: boolean;
  readonly plate: string;
  readonly limit?: number;
  // B-LEG-M01-02 — filtros de servidor (busca multi-campo, fila, período, autoridade, paginação).
  readonly search?: string;
  readonly queue?: ImpoundQueueFilter;
  readonly authority?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly missingRequiredEntryPhotos?: boolean;
  // B-LEG-M01-04 (04b) — filtro de restrição ativa (restriction_type) e o campo de data do período (period_field).
  readonly restrictionType?: ProcessRestrictionFilter;
  readonly periodField?: "entry" | "exit";
  // B-LEG-M07-05 (05c) — situação da nota (nfse_situation); o servidor restringe aos liberados.
  readonly nfseSituation?: import("./nfse-list").NfseListFilter;
  // B-LEG-M01-01 (fatia 01c) — filtros das filas de saída (só valem com queue other_destinations/judicial).
  readonly exitKind?: ProcessExitKind;
  readonly destinationType?: ProcessExitDestinationType;
  readonly yardDaysMin?: number;
  readonly termPending?: boolean;
  readonly yardDaysMax?: number;
  readonly offset?: number;
  // Ordenação de SERVIDOR (o estoque inteiro, não só a página carregada). Campo da allowlist do backend.
  readonly sortBy?: ProcessSortField;
  readonly sortDir?: "asc" | "desc";
};

// Espelha IMPOUND_SORT_FIELDS (src/modules/impound/impound.types.ts).
export type ProcessSortField = "entered_at" | "vehicle_plate" | "vehicle_brand" | "vehicle_model" | "vehicle_color" | "status" | "origin_authority" | "created_at";

/** Documentos de entrada conferidos na recepção. `checkedBy` é o NOME de quem conferiu (o servidor não devolve o código). */
export type ReceptionDocumentType = "crlv" | "trv";
export type ReceptionDocuments = {
  readonly items: readonly { readonly type: ReceptionDocumentType; readonly present: boolean }[];
  readonly paper: readonly ReceptionDocumentType[];
  readonly missingCount: number;
  readonly version: number;
  readonly checkedBy: string | null;
  readonly checkedAt: string | null;
};

export type ProcessesApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// O servidor aplica a máscara antes de devolver o retrato. A UI conserva esses valores como recebidos.
export type ProcessPartyRole = "OWNER" | "BUYER" | "DRIVER" | "ATTORNEY" | "PAYER" | "RECIPIENT" | "REPAIR_SHOP_CONTACT" | "TRANSPORTER" | "AUCTION_WINNER";
export type ProcessPartyDto = {
  readonly id: string;
  readonly processId: string;
  readonly partyId: string;
  readonly role: ProcessPartyRole;
  readonly roleLabel: string;
  readonly source: string;
  readonly effectiveAt: string;
  readonly endedAt: string | null;
  readonly snapshot: { readonly displayName: string; readonly document: string | null; readonly contacts?: readonly ProcessPartyContact[]; readonly procuracaoReference?: string | null };
  readonly party: { readonly displayName?: string; readonly name?: string; readonly document?: string | null; readonly contacts?: readonly ProcessPartyContact[] };
  readonly recordedByName: string | null;
};
export type ProcessPartyContact = { readonly kind?: "ADDRESS" | "PHONE" | "EMAIL"; readonly street?: string | null; readonly number?: string | null; readonly complement?: string | null; readonly neighborhood?: string | null; readonly city?: string | null; readonly state?: string | null; readonly postalCode?: string | null; readonly ibgeCode?: string | null; readonly phone?: string | null; readonly email?: string | null; readonly isCurrent?: boolean };
export type ProcessPartyInsight = { readonly partyId: string; readonly erpCount: number; readonly historicalCount: number | null; readonly avgRoleDelayHours: number | null };
export type PersonGap = "missing_owner" | "owner_missing_address";
export type ProcessFiltersPreference = { readonly personGap?: PersonGap | "" | null };
export type PartyRegistrySearchItem = {
  readonly party: { readonly id: string; readonly displayName?: string; readonly document?: string | null };
  readonly processCount: number;
  readonly activeProcessCount: number;
};
export type PartyRegistrySearchResult = {
  readonly rows: readonly PartyRegistrySearchItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
};
export type RegisterProcessPartyBody = {
  readonly client_action_id?: string;
  readonly role: ProcessPartyRole;
  readonly party_id?: string;
  readonly display_name?: string;
  readonly document_type?: "CPF" | "CNPJ" | "FOREIGN";
  readonly document?: string;
  readonly contacts?: readonly Record<string, string>[];
  readonly procuracao_reference?: string;
};

// Endereço em partes (D-MIG-ENDERECO-EM-TODO-CADASTRO): todos os campos editáveis; CEP preenche, operador completa.
export type ProcessOwnerAddress = {
  readonly postalCode?: string;
  readonly street?: string;
  readonly number?: string;
  readonly complement?: string;
  readonly neighborhood?: string;
  readonly city?: string;
  readonly state?: string;
  readonly ibge?: string;
};

// Criação manual MÍNIMA (R3): identidade + origin_authority (req) + profile_id (req) + yard_id (opcional).
// D-Ω5P-09: bem não identificado exige justificativa (unidentifiedReason). O processo nasce IN_REMOVAL.
export type ProcessCreatePayload = {
  // B-GRV-PROCESSO-ENTRADA-REENVIO — chave do envio (mora no rascunho) e a confirmação do aviso de placa já aberta.
  readonly actionId?: string;
  readonly confirmOpenProcess?: boolean;
  readonly profileId: string;
  readonly originAuthority: string;
  readonly yardId?: string;
  // B-LEG-M12-12b — setor/filial e UOP da entrada; lacre, motor e dados da remoção.
  readonly branchId?: string;
  readonly uopId?: string;
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly authorityCredentialId?: string;
  readonly sealNumber?: string;
  readonly engineNumber?: string;
  readonly removalCalledTime?: string;
  readonly removalArrivalTime?: string;
  readonly removalDistanceKm?: string;
  readonly removalOriginCity?: string;
  readonly removalDestinationCity?: string;
  readonly vehiclePlate?: string;
  readonly vehicleChassis?: string;
  readonly vehicleRenavam?: string;
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly vehicleYear?: number;
  readonly vehicleTypeId?: string;
  readonly removalDocumentNumber?: string;
  readonly driverName?: string;
  readonly ownerName?: string;
  readonly ownerAddress?: ProcessOwnerAddress;
  readonly vehicleUnidentified?: boolean;
  readonly unidentifiedReason?: string;
  readonly originAgentName?: string;
  readonly authorityCaseNumber?: string;
  readonly incidentReportNumber?: string;
  readonly legalBasis?: string;
  // B-LEG-M12-12C — data de entrada informada (ISO), motivo quando é de outro dia e os itens de cobrança confirmados.
  readonly enteredAt?: string;
  readonly entryDateReason?: string;
  readonly chargeItems?: readonly ProcessChargeItemInput[];
};

// B-LEG-M12-12C — item de cobrança confirmado na entrada: devolve ao servidor a tarifa que a prévia mostrou (ele
// recarrega a tarifa e grava SEMPRE o preço dela; eco diferente = prévia vencida). Só REMOVAL nasce da prévia.
export type ProcessChargeItemInput = {
  readonly source: "PROFILE_REMOVAL";
  readonly kind: "REMOVAL";
  readonly tariffId: string;
  readonly serviceCatalogId: string;
  readonly quantity: string;
  readonly unitAmount: string;
  readonly currency: string;
};

// B-LEG-M12-12C — prévia dos itens de cobrança da entrada (GET /impound-processes/entry-charge-preview).
export type EntryChargePreviewItem = {
  readonly source: "PROFILE_REMOVAL";
  readonly serviceCatalogId: string;
  readonly serviceCatalogName: string;
  readonly kind: "REMOVAL";
  readonly kindLabel: string;
  readonly billingModeLabel: string;
  readonly quantity: string;
  readonly unitAmount: string;
  readonly totalAmount: string;
  readonly tariffId: string;
};
export type EntryChargePreviewDaily = {
  readonly serviceCatalogName: string;
  readonly billingModeLabel: string;
  readonly quantity: string;
  readonly unitAmount: string;
  readonly currency: string;
};
export type EntryChargePreview = {
  readonly currency: string;
  readonly items: readonly EntryChargePreviewItem[];
  readonly daily: EntryChargePreviewDaily | null;
  readonly warnings: readonly ProcessCreateWarning[];
};
export type EntryChargePreviewParams = {
  readonly profileId: string;
  readonly yardId: string;
  readonly branchId?: string;
  readonly vehicleTypeId?: string;
  readonly enteredAt?: string;
};
// Estado da seção na tela: "forbidden" esconde a seção (o servidor segue sendo a autoridade).
export type EntryChargePreviewState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly preview: EntryChargePreview }
  | { readonly status: "error" }
  | { readonly status: "forbidden" };

export type ProcessUpdatePayload = {
  readonly vehiclePlate?: string | null;
  readonly vehicleChassis?: string | null;
  readonly vehicleRenavam?: string | null;
  readonly vehicleBrand?: string | null;
  readonly vehicleModel?: string | null;
  readonly vehicleColor?: string | null;
  readonly vehicleYear?: number | null;
  readonly vehicleTypeId?: string | null;
  readonly removalDocumentNumber?: string | null;
  readonly driverName?: string | null;
  readonly ownerName?: string | null;
  readonly ownerAddress?: ProcessOwnerAddress;
  readonly enteredAt?: string | null;
  readonly entryDateReason?: string | null;
  readonly originAgentName?: string | null;
  readonly authorityCaseNumber?: string | null;
  readonly incidentReportNumber?: string | null;
  readonly legalBasis?: string | null;
  readonly financialInstitutionId?: string | null;
  readonly supplierId?: string | null;
  readonly towDriverId?: string | null;
  readonly authorityCredentialId?: string | null;
};

export type ProcessCreateField =
  | "profileId"
  | "originAuthority"
  | "vehiclePlate"
  | "unidentifiedReason"
  | "ownerName"
  // B-LEG-M12-12b — mínimo da entrada manual (RN-PP-016) e os campos da remoção.
  | "vehicleBrand"
  | "vehicleModel"
  | "vehicleColor"
  | "vehicleTypeId"
  | "removalDocumentNumber"
  | "yardId"
  | "branchId"
  | "uopId"
  | "supplierId"
  | "towDriverId"
  | "authorityCredentialId"
  | "removalCalledTime"
  | "removalArrivalTime"
  | "removalDistanceKm"
  // B-LEG-M12-12C — data de entrada (passo 2), motivo do lançamento de outro dia (passo 2) e itens (passo 3).
  | "enteredAt"
  | "entryDateReason"
  | "chargeItems";

export type ProcessCreateFieldError = {
  readonly field: ProcessCreateField;
  readonly message: string;
};

// Ω-VID PR-08 — resumo ESTREITO de uma ChecklistRun vinculada ao processo (aba "Checklist do Guincho" do dossiê).
// §allowlist: espelha o DTO backend toChecklistRunSummaryListDto — sem hash-chain, sem tenant_id, sem PII.
// Os três campos de versionamento por reabertura (`reopenedFromRunId`/`supersededByRunId`/`currentRunId`) são
// consumidos em ChecklistRunsPanel.tsx para rotular "Versão substituída" / "Versão atual" / única (B-SAN3-11).
// Consome o AUTO-link criado na criação do processo (PR-05 dos Pátios). Fecha P-CHK-DOSSIE-VERSAO-NA-UI.
export type ChecklistRunStatus =
  | "in_progress"
  | "completed"
  | "completed_with_divergence"
  | "pending_acknowledgement"
  | "cancelled";

export type YardChecklistComparison = {
  readonly state: "missing_entry" | "missing_exit" | "incompatible_models" | "comparable";
  readonly entryRunId: string | null;
  readonly exitRunId: string | null;
  readonly entryStatus: string | null;
  readonly exitStatus: string | null;
  readonly acknowledgementStatus: "not_required" | "pending" | "acknowledged";
  readonly exitProofStatus: string;
  readonly releaseId: string | null;
  readonly recipientName: string | null;
  readonly recipientPartyId: string | null;
  readonly recipientVersion: number | null;
  readonly differences: readonly {
    readonly componentKey: string;
    readonly label: string;
    readonly entryValue: unknown;
    readonly exitValue: unknown;
  }[];
};

export type YardExitChecklistRun = {
  readonly kind: "created" | "existing";
  readonly runId: string;
  readonly status: ChecklistRunStatus;
};

export type ChecklistRunSummaryItem = {
  readonly collectionInstruments?: import("../../checklists/collection-instruments").CollectionInstruments;
  readonly id: string;
  readonly templateId: string;
  // Ω-VID PR-08 — nome do formulário (rótulo público que o guincheiro já vê no app) → identidade da linha na aba
  // do dossiê. null quando o backend não resolve o nome (a UI cai no rótulo genérico).
  readonly templateName: string | null;
  readonly templateVersion: number;
  readonly role: string | null;
  readonly status: ChecklistRunStatus;
  readonly relatedEntityType: string | null;
  readonly relatedEntityId: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  // B-SAN3-11 — campos de versionamento por reabertura (espelham o DTO; null = "não se aplica")
  readonly reopenedFromRunId: string | null;    // de onde ESTA versão nasceu (salto para trás); null se nunca reaberta
  readonly supersededByRunId: string | null;    // quem substituiu ESTA versão (sucessor imediato); null = vigente
  readonly currentRunId: string | null;         // fim da cadeia (a que vale hoje); null na própria vigente
  readonly historical?: boolean;                // veio do sistema antigo: só consulta, o servidor recusa reabrir
  // d15colsrv (F4) — vistoria de coleta/entrega preenchida pela web: motivo e data, por versão. null = feita no local.
  readonly collectionJustification?: { readonly reason: string; readonly justifiedByName: string | null; readonly justifiedAt: string } | null;
};

// Ω-VID PR-09 — item do Histórico de Custódias: uma passagem do MESMO veículo (identidade) pelo pátio. §allowlist:
// espelha o DTO estreito toCustodyHistoryListDto — sem tenant_id/identity_id/hash. `status` é o enum (a UI aplica
// rótulo/tom PT-BR). `isCurrent` marca o processo que o dossiê está exibindo.
export type CustodyHistoryItem = {
  readonly id: string;
  readonly vehiclePlate: string | null;
  readonly vehicleUnidentified: boolean;
  readonly status: string;
  readonly enteredAt: string | null;
  readonly yardName: string | null;
  readonly isCurrent: boolean;
};

// ─────────────── B-LEG-M02-10 fatia 10d — versões da vistoria de recepção (dossiê web) ───────────────
// Contrato `impound_intake_inspection_correction@2026-12-11.b-leg-m02-10b` (API_CONTRACTS.md §3.6.4): GET/POST
// /impound-processes/:id/inspection/versions. Allowlist por desenho: só o laudo e os metadados da versão. O autor
// (`authorId`), quem concluiu (`completedBy`) e os ids de anexo das fotos NÃO entram no front: são identificadores crus,
// sem rótulo de exibição no servidor (§2.8/§3); as fotos seguem na aba Fotos.
export type InspectionVersionState = "ORIGINAL" | "CORRECTION";

/** O laudo congelado numa versão (os campos que se comparam entre versões). */
export type InspectionAssessmentFields = Pick<InspectionData,
  "doorCount" | "manufactureYear" | "plateCondition" | "fuelType" | "fuelQuantity" | "hasKey"
>;

export type InspectionLaudo = InspectionAssessmentFields & {
  readonly inspectedAt: string;
  readonly agentName: string | null;
  readonly bodyworkState: string | null;
  readonly paintState: string | null;
  readonly tiresState: string | null;
  readonly internalObjects: string | null;
  readonly missingEquipment: string | null;
  readonly odometerKm: string | null;
  readonly observations: string | null;
  readonly signerName: string | null;
  readonly signatureStatus: SignatureStatus;
  readonly signedAt: string | null;
  readonly completedAt: string | null;
};

export type InspectionVersionItem = {
  readonly id: string;
  readonly version: number;
  readonly state: InspectionVersionState;
  readonly stateLabel: string;
  /** O motivo só existe nas versões maiores que 1 (CHECK do banco); só vem a quem tem `impound:read`. */
  readonly reason: string | null;
  readonly previousVersionId: string | null;
  readonly createdAt: string;
  readonly laudo: InspectionLaudo;
};

/** Sem correção ainda: `currentVersion: 1` e `items: []` (a versão 1 só é gravada na primeira correção). */
export type InspectionVersionsData = {
  readonly currentVersion: number;
  readonly items: readonly InspectionVersionItem[];
};

/** Campos do laudo que a gestão corrige pela web (placa, lacre e assinatura NÃO se corrigem aqui). */
export type InspectionCorrectionField =
  | "agentName"
  | "odometerKm"
  | "tiresState"
  | "bodyworkState"
  | "paintState"
  | "internalObjects"
  | "missingEquipment"
  | "observations";

export type InspectionCorrectionInput = {
  readonly reason: string;
  /** A versão vigente que a tela viu; divergente da do servidor = 409 `inspection_version_stale`, nada gravado. */
  readonly expectedVersion: number;
  /** Só os campos que mudaram; `null` limpa o campo. */
  readonly changes: Readonly<Partial<Record<InspectionCorrectionField, string | null>>>;
};

export type InspectionCorrectionResult = {
  readonly version: InspectionVersionItem;
  readonly previous: InspectionVersionItem;
};

// B-LEG-M01-13 (fatia 13b) — consulta externa do veículo pela placa (contrato da 13a1, `API_CONTRACTS.md`). Só as chaves
// do §3.7 do plano: nunca custo, moeda, organização, reserva, `client_action_id` nem resposta bruta.
export type VehicleLookupStatus = "FOUND" | "NOT_FOUND" | "FAILED";
export type VehicleLookupApplication = "FILLED" | "NO_EMPTY_FIELD" | "NOT_APPLIED";
export type VehicleLookupField = "vehicleBrand" | "vehicleModel" | "vehicleColor" | "vehicleYear" | "vehicleChassis" | "vehicleRenavam";

export type VehicleLookupVehicle = {
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly year: number | null;
  readonly chassis: string | null;
  readonly renavam: string | null;
};

export type VehicleLookupRestriction = { readonly code: string };

export type VehicleLookupItem = {
  readonly id: string;
  readonly occurredAt: string;
  readonly source: string | null;
  readonly status: VehicleLookupStatus;
  readonly failureReason: string | null;
  readonly vehicleApplication: VehicleLookupApplication | null;
  readonly filledFields: readonly VehicleLookupField[];
  /** `null` em NOT_FOUND e FAILED: desconhecido, nunca "vazio". */
  readonly vehicle: VehicleLookupVehicle | null;
  /** `null` = não informadas; lista vazia só existe em FOUND. */
  readonly restrictions: readonly VehicleLookupRestriction[] | null;
  readonly observedAt: string | null;
  readonly performedByName: string | null;
  readonly unitCost?: string;
  readonly currency?: string;
};

export type VehicleLookupAvailability = "AVAILABLE" | "PROVIDER_UNAVAILABLE" | "NO_DAILY_LIMIT" | "LIMIT_REACHED";

export type VehicleLookupQuota = {
  readonly availability: VehicleLookupAvailability;
  readonly dailyLimit: number | null;
  readonly usedToday: number;
  readonly remainingToday: number | null;
  readonly resetsAt: string | null;
};

// ─────────────── B-LEG-M01-05 (fatia 05c) — atos do processo no dossiê ───────────────

/** Bloqueio ativo (05a), derivado dos eventos do servidor: a etapa de volta e o instante do bloqueio. */
export type ActiveHold = { readonly originStatus: ImpoundStatus; readonly since: string };

/** Motivos da reentrada aceitos pelo servidor (`REENTRY_REASONS`, decisão D-DONO-1812-REENTRADA-P1-A). */
export type ReentryReason = "ERROR_CORRECTION" | "CUSTODY_EXTENSION" | "NEW_REMOVAL";

export type HoldProcessInput = { readonly foundation: string };
export type ReleaseProcessHoldInput = { readonly reason: string; readonly documentReference: string };
// `duplicateOfProcessId` só vai quando a pessoa marca "É repetido de outro processo" e escolhe o que fica.
export type VoidProcessInput = { readonly reason: string; readonly clientActionId: string; readonly duplicateOfProcessId?: string };
export type ReenterProcessInput = { readonly reason: ReentryReason; readonly clientActionId: string };

// B-LEG-M08-10b (fatia 10b2) — consulta externa PAGA do proprietário pelo processo. Allowlist do contrato: nada de
// custo, moeda, documento completo ou resultado bruto.
export type OwnerLookupStatus = "FOUND" | "NOT_FOUND" | "FAILED";
export type OwnerLookupApplication = "OWNER_CREATED" | "OWNER_LINKED" | "CONTACTS_MERGED" | "SUGGESTION_MISMATCH" | "SUGGESTION_UNCONFIRMED" | "NOT_APPLIED";

export type OwnerSuggestion = {
  readonly reason: "IDENTITY_MISMATCH" | "IDENTITY_UNCONFIRMED";
  readonly documentMasked: string | null;
  readonly nameMasked: string | null;
};

export type OwnerLookupResult = {
  readonly status: OwnerLookupStatus;
  readonly application: OwnerLookupApplication | null;
  readonly contactsAdded: number;
  readonly suggestion: OwnerSuggestion | null;
  readonly remainingToday: number | null;
};

export type OwnerLookupCall = {
  readonly id: string;
  readonly occurredAt: string;
  readonly status: OwnerLookupStatus;
  readonly application: OwnerLookupApplication | null;
  readonly contactsAdded: number;
  readonly performedByName: string | null;
};
