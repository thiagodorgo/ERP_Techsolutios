import type { BranchRepository } from "../branches/branch.repository.js";
import type { ChecklistRepository, RepositoryRunDetails } from "../checklists/checklist.repository.js";
import { parseChecklistSignatureAnswer } from "../checklists/checklist.signature.js";
import type { YardRepository } from "../yard/yard.repository.js";
import type { ImpoundProcess } from "./impound.types.js";

type Readers = {
  readonly yards: Pick<YardRepository, "findYardById">;
  readonly branches: Pick<BranchRepository, "findById">;
  readonly checklists: Pick<ChecklistRepository, "getTemplateForRun">;
  readonly readPlatform: (tenantId: string, processId: string) => Promise<string | undefined>;
  readonly retainLogo: (tenantId: string, branchId: string, attachmentId: string) => Promise<boolean>;
};

const labelValue = (label: string, value: string | number | null | undefined, x: number, y: number, valueX: number) =>
  ({ label, value: value ?? null, x, y, valueX });

const LEGACY_ITEMS = [
  ["vi_pneus_dianteiros", "Pneus Dianteiros", 30, 260, 110],
  ["vi_pneus_traseiros", "Pneus Traseiros", 130, 260, 220],
  ["vi_retrovisor_eletrico", "Retrovisor Elétrico", 250, 260, 350],
  ["vi_retrovisor_comum", "Retrovisor Comum", 370, 260, 455],
  ["vi_frisos_laterais", "Frisos Laterais", 475, 260, 555],
  ["vi_farol_milha", "Farol de Milha", 30, 270, 110],
  ["vi_farol_neblina", "Farol de Neblina", 130, 270, 220],
  ["vi_rodas_liga", "Rodas de Liga", 250, 270, 350],
  ["vi_rodas_aco", "Rodas de Aço", 370, 270, 455],
  ["vi_calotas", "Calotas", 475, 270, 555],
  ["vi_chaves", "Chaves de Ignição", 30, 280, 110],
  ["vi_chave_codificada", "Chave Codificada", 130, 280, 220],
  ["vi_bateria", "Bateria", 250, 280, 350],
  ["vi_radio", "Rádio", 370, 280, 455],
  ["vi_radio_cd_player", "Rádio CD Player", 475, 280, 555],
  ["vi_radio_transmissor", "Rádio Transmissor", 30, 290, 110],
  ["vi_caixa_selada", "Caixa Selada", 130, 290, 220],
  ["vi_painel_digital", "Painel Digital", 250, 290, 350],
  ["vi_painel_analogico", "Painel Analógico", 370, 290, 455],
  ["vi_geladeira", "Geladeira", 475, 290, 555],
  ["vi_cozinha", "Cozinha", 30, 300, 110],
  ["vi_acendedor_cigarro", "Acendedor de Cigarro", 130, 300, 220],
  ["vi_alto_falantes", "Alto-Falantes", 250, 300, 350],
  ["vi_amplificador", "Amplificador", 370, 300, 455],
  ["vi_antena_eletrica", "Antena Elétrica", 475, 300, 555],
  ["vi_antena_comum", "Antena Comum", 30, 310, 110],
  ["vi_antena_interna", "Antena Interna", 130, 310, 220],
  ["vi_console", "Console", 250, 310, 350],
  ["vi_tapetes", "Tapetes", 370, 310, 455],
  ["vi_tampao_traseiro", "Tampão Traseiro", 475, 310, 555],
  ["vi_buzina_ar_eletrica", "Buzina Ar/Elétrica", 30, 320, 110],
  ["vi_banco_dianteiro_d", "Banco Dianteiro Direito", 130, 320, 220],
  ["vi_banco_dianteiro_e", "Banco Dianteiro Esquerdo", 250, 320, 350],
  ["vi_banco_traseiro", "Banco Traseiro", 370, 320, 455],
  ["vi_alarme", "Alarme", 475, 320, 555],
  ["vi_extintor", "Extintor", 30, 330, 110],
  ["vi_estepe", "Estepe", 130, 330, 220],
  ["vi_triangulo", "Triângulo", 250, 330, 350],
  ["vi_macaco", "Macaco", 370, 330, 455],
  ["vi_protecao_carter", "Protetor de Cárter", 475, 330, 555],
  ["vi_suspensao", "Suspensão", 30, 340, 110],
  ["vi_interclima", "Interclima", 130, 340, 220],
  ["vi_ar_condicionado", "Ar Condicionado", 250, 340, 350],
  ["vi_tacografo", "Tacógrafo", 370, 340, 455],
  ["vi_rodoar", "Rodoar", 475, 340, 555],
  ["vi_localizador_gps", "Localizador/GPS", 30, 350, 110],
  ["vi_documentos", "Documentos", 130, 350, 220],
  ["vi_compart_motor", "Compartimento do Motor", 250, 350, 350],
  ["vi_etiq_batente_porta", "Etiqueta Batente Porta", 370, 350, 455],
  ["vi_etiq_assoalho", "Etiqueta Assoalho", 475, 350, 555],
  ["vi_gravacao_vis_vidro_d", "Gravação Vidro D.", 30, 360, 110],
  ["vi_gravacao_vis_vidro_t", "Gravação Vidro T.", 130, 360, 220],
  ["vi_gravacao_vis_vidro_dd", "Gravação Vidro D. D.", 250, 360, 350],
  ["vi_gravacao_vis_vidro_de", "Gravação Vidro D. E.", 370, 360, 455],
  ["vi_gravacao_vis_vidro_td", "Gravação Vidro T. D.", 475, 360, 555],
  ["vi_gravacao_vis_vidro_te", "Gravação Vidro T. E.", 30, 370, 110],
  ["vi_placa_lacre", "Lacre Placa", 130, 370, 220],
  ["vi_motor", "Motor", 250, 370, 350],
  ["vi_cambio", "Cambio", 370, 370, 455],
  ["vi_chave_roda", "Chave de Roda", 475, 370, 555],
  ["vi_quantcombustivel", "Quant. Combustível", 30, 380, 110],
  ["vi_nmotor", "Numero do Motor", 250, 380, 350],
] as const;

const PHOTO_SLOTS = [
  [1, 1, 30, 430, 230, 150], [2, 1, 330, 430, 230, 150],
  [3, 2, 40, 240, 135, 80], [4, 2, 225, 240, 135, 80], [5, 2, 420, 240, 135, 80],
  [6, 2, 40, 370, 135, 80], [7, 2, 225, 370, 135, 80], [8, 2, 420, 370, 135, 80],
  [9, 2, 40, 500, 135, 80], [10, 2, 225, 500, 135, 80], [11, 2, 420, 500, 135, 80],
] as const;

function photoPosition(value: unknown): number | null {
  return typeof value === "string" && /^PHOTO_(0[1-9]|1[01])$/.test(value) ? Number(value.slice(-2)) : null;
}

function photoLabel(position: number): string {
  return position === 1 ? "Frente" : position === 2 ? "Traseira" : `Foto ${position}`;
}

type PrintPhoto = {
  position: number | null;
  label: string;
  attachmentId: string | null;
  page?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

function displayAnswer(value: unknown): string | number | null {
  return typeof value === "string" || typeof value === "number" ? value : null;
}

// Paridade do impresso de saída: PAR/par-vistoria-fotos-docs.csv, vistoria-fotos-docs-005.
// Os dados e as referências dos arquivos são guardados com a emissão, sem ler o cadastro na reimpressão.
export async function buildExitInspectionPrint(process: ImpoundProcess, source: RepositoryRunDetails, readers: Readers) {
  const { tenantId } = process;
  const [yard, template, platform] = await Promise.all([
    process.yardId ? readers.yards.findYardById(tenantId, process.yardId) : undefined,
    readers.checklists.getTemplateForRun(tenantId, source.run.templateId, source.run),
    readers.readPlatform(tenantId, process.id),
  ]);
  const branchId = process.branchId ?? yard?.branchId ?? null;
  const branch = branchId ? await readers.branches.findById(tenantId, branchId) : undefined;
  const logoId = branch?.logoAttachmentId;
  const retainedLogo = branch && logoId && await readers.retainLogo(tenantId, branch.id, logoId) ? logoId : null;
  const timezone = yard?.timezone ?? "America/Sao_Paulo";
  const enteredAt = process.enteredAt ?? process.declaredEnteredAt;
  const date = enteredAt && new Intl.DateTimeFormat("pt-BR", { timeZone: timezone }).format(enteredAt);
  const time = enteredAt && new Intl.DateTimeFormat("pt-BR", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(enteredAt);
  const components = (template?.version === source.run.templateVersion ? template.components : [])
    .slice().sort((a, b) => a.orderIndex - b.orderIndex);
  const answers = new Map(source.answers.map(({ componentId, value }) => [componentId, value]));
  const componentColumns = new Map(components.map(({ id, config, componentKey }) => [
    typeof config.sourceColumn === "string" ? config.sourceColumn : componentKey.split(".").at(-1), id,
  ]));
  const answer = (column: string) => {
    const id = componentColumns.get(column);
    return id ? displayAnswer(answers.get(id)) : null;
  };
  const signatureIds = new Set(components.filter(({ type }) => type === "signature").map(({ id }) => id));
  const signatures = source.answers.flatMap(({ componentId, value }) => {
    const signature = parseChecklistSignatureAnswer(value);
    if (!signature) return [];
    signatureIds.add(componentId);
    return [{
      ...signature,
      attachmentId: source.attachments.find(({ id, componentId: attachedTo }) => id === signature.attachmentId && attachedTo === componentId)?.id ?? null,
    }];
  });
  const signatureLine = (label: string, roles: readonly string[]) => {
    const signature = signatures.find(({ role }) => roles.includes(role));
    return { label, name: signature?.name ?? null, status: signature?.status ?? null, attachmentId: signature?.attachmentId ?? null };
  };
  const evidence = source.attachments
    .filter(({ componentId, mimeType }) => !signatureIds.has(componentId) && mimeType?.startsWith("image/"))
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id));
  const evidenceByPosition = new Map<number, string>();
  const unpositioned: string[] = [];
  for (const { id, metadata } of evidence) {
    const position = photoPosition(metadata.position);
    if (position === null) unpositioned.push(id);
    else if (!evidenceByPosition.has(position)) evidenceByPosition.set(position, id);
  }

  const placed = new Set<string>();
  const photos: PrintPhoto[] = PHOTO_SLOTS.map(([position, page, x, y, width, height]) => {
    const attachmentId = evidenceByPosition.get(position) ?? unpositioned.shift() ?? null;
    if (attachmentId) placed.add(attachmentId);
    return { position, page, x, y, width, height, label: photoLabel(position), attachmentId };
  });
  for (const { id, metadata } of evidence) {
    if (placed.has(id)) continue;
    const position = photoPosition(metadata.position);
    photos.push({
      position, attachmentId: id,
      label: position === null ? "Foto sem posição registrada" : photoLabel(position),
    });
  }

  return {
    title: "CHECKLIST DE SAÍDA DO VEÍCULO",
    paper: "A4",
    pages: 2,
    header: {
      branchId,
      logoAttachmentId: retainedLogo,
      yard: yard?.name ?? null,
      fields: [
        labelValue("Empresa", branch?.name, 130, 42, 130), labelValue("CNPJ", branch?.cnpj, 130, 53, 130),
        labelValue("Endereço", [branch?.street, branch?.number, branch?.district, branch?.city].filter(Boolean).join(" - ") || null, 130, 61, 130),
        labelValue("Telefone", branch?.phone, 130, 69, 130), labelValue("E-mail", branch?.companyEmail, 130, 77, 130),
      ],
    },
    vehicle: {
      title: "Dados do Veículo",
      fields: [
        labelValue("Origem", process.removalOriginCity ?? process.originAuthority, 30, 150, 75),
        labelValue("Motorista", null, 160, 150, 200),
        labelValue("Data", date, 310, 150, 350),
        labelValue("Hora", time, 440, 150, 470),
        labelValue("Plataforma", platform, 30, 160, 75),
        labelValue("Condutor", process.driverName, 160, 160, 200),
        labelValue("Tipo", process.vehicleCategory, 310, 160, 350),
        labelValue("Contato", null, 30, 170, 75),
        labelValue("Ano", process.vehicleYear, 160, 170, 200),
        labelValue("Cor", process.vehicleColor, 310, 170, 350),
        labelValue("Marca", process.vehicleBrand, 440, 170, 470),
        labelValue("Modelo", process.vehicleModel, 30, 180, 75),
        labelValue("Chassi", process.vehicleChassis, 310, 180, 350),
        labelValue("Km", answer("vi_km"), 440, 180, 470),
        labelValue("DRV", process.removalDocumentNumber, 30, 190, 75),
        labelValue("Placa", process.vehiclePlate, 160, 190, 200),
        labelValue("Renavam", process.vehicleRenavam, 310, 190, 350),
        labelValue("Destino", process.removalDestinationCity, 440, 190, 470),
        labelValue("Motivo", process.legalBasis ?? process.unidentifiedReason, 30, 200, 75),
      ],
    },
    inspection: {
      title: "Dados da Vistoria",
      legend: "Legenda S = Sim  |  N = Não  |  A = Avariado",
      fields: LEGACY_ITEMS.map(([column, label, x, y, valueX]) => labelValue(label, answer(column), x, y, valueX)),
      observation: answer("vi_obs"),
    },
    photos,
    signatures: [
      signatureLine("Assinatura do Vistoriador", ["inspector", "agent"]),
      signatureLine("Assinatura do Condutor", ["responsible", "driver"]),
    ],
  };
}
