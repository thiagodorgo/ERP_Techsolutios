import type { BranchRepository } from "../branches/branch.repository.js";
import type { ChecklistRepository, RepositoryRunDetails } from "../checklists/checklist.repository.js";
import { parseChecklistSignatureAnswer } from "../checklists/checklist.signature.js";
import type { YardRepository } from "../yard/yard.repository.js";
import type { ImpoundProcess } from "./impound.types.js";

type Readers = {
  readonly yards: Pick<YardRepository, "findYardById">;
  readonly branches: Pick<BranchRepository, "findById">;
  readonly checklists: Pick<ChecklistRepository, "getTemplateForRun">;
  readonly retainLogo: (tenantId: string, branchId: string, attachmentId: string) => Promise<boolean>;
};

const labelValue = (label: string, value: string | number | null | undefined) => ({ label, value: value ?? null });
const INSPECTION_VALUES: Record<string, string> = { S: "Sim", N: "Não", A: "Avariado" };

function displayAnswer(value: unknown): string | number | null {
  if (typeof value === "string") return INSPECTION_VALUES[value] ?? value;
  if (typeof value === "number") return value;
  return null;
}

// Paridade do impresso de saída: PAR/par-vistoria-fotos-docs.csv, vistoria-fotos-docs-005.
// Os dados e as referências dos arquivos são guardados com a emissão, sem ler o cadastro na reimpressão.
export async function buildExitInspectionPrint(process: ImpoundProcess, source: RepositoryRunDetails, readers: Readers) {
  const { tenantId } = process;
  const [yard, template] = await Promise.all([
    process.yardId ? readers.yards.findYardById(tenantId, process.yardId) : undefined,
    readers.checklists.getTemplateForRun(tenantId, source.run.templateId),
  ]);
  const branchId = process.branchId ?? yard?.branchId ?? null;
  const branch = branchId ? await readers.branches.findById(tenantId, branchId) : undefined;
  const logoId = branch?.logoAttachmentId;
  const retainedLogo = branch && logoId && await readers.retainLogo(tenantId, branch.id, logoId) ? logoId : null;
  const timezone = yard?.timezone ?? "America/Sao_Paulo";
  const inspectedAt = source.run.completedAt ?? source.run.startedAt;
  const components = (template?.version === source.run.templateVersion ? template.components : [])
    .slice().sort((a, b) => a.orderIndex - b.orderIndex);
  const answers = new Map(source.answers.map(({ componentId, value }) => [componentId, value]));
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
  const photos = source.attachments
    .filter(({ componentId, mimeType }) => !signatureIds.has(componentId) && mimeType?.startsWith("image/"))
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id))
    .slice(0, 9)
    .map(({ id, componentId }, index) => ({
      position: index + 1,
      label: components.find(({ id: component }) => component === componentId)?.label ?? `Foto ${index + 1}`,
      attachmentId: id,
    }));

  return {
    title: "CHECKLIST DE SAÍDA DO VEÍCULO",
    paper: "A4",
    header: {
      branchId,
      logoAttachmentId: retainedLogo,
      fields: [
        labelValue("Empresa", branch?.name), labelValue("CNPJ", branch?.cnpj),
        labelValue("Endereço", [branch?.street, branch?.number, branch?.district, branch?.city].filter(Boolean).join(", ") || null),
        labelValue("Telefone", branch?.phone), labelValue("E-mail", branch?.companyEmail), labelValue("Pátio", yard?.name),
      ],
    },
    vehicle: {
      title: "Dados do Veículo",
      fields: [
        labelValue("Data", new Intl.DateTimeFormat("pt-BR", { timeZone: timezone }).format(inspectedAt)),
        labelValue("Hora", new Intl.DateTimeFormat("pt-BR", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(inspectedAt)),
        labelValue("Tipo", process.vehicleCategory), labelValue("Ano", process.vehicleYear),
        labelValue("Cor", process.vehicleColor), labelValue("Marca", process.vehicleBrand), labelValue("Modelo", process.vehicleModel),
        labelValue("Chassi", process.vehicleChassis), labelValue("DRV", process.removalDocumentNumber),
        labelValue("Placa", process.vehiclePlate), labelValue("Renavam", process.vehicleRenavam),
      ],
    },
    inspection: {
      title: "Dados da Vistoria",
      legend: "Legenda: S = Sim | N = Não | A = Avariado",
      fields: components.filter(({ type }) => type !== "signature").map(({ id, label }) => labelValue(label, displayAnswer(answers.get(id)))),
    },
    photos,
    signatures: [
      signatureLine("Assinatura do Vistoriador", ["inspector", "agent"]),
      signatureLine("Assinatura do Condutor", ["responsible", "driver"]),
    ],
  };
}
