import { apiRequest } from "../../services/api/client";
import type {
  ApplicabilityRule,
  ApplicabilityRuleInput,
  ApplicabilityRulePatch,
  ChecklistApiContext,
  CreateTenantChecklistInput,
  TenantChecklist,
  TenantChecklistComponentCatalogItem,
  UpdateTenantChecklistInput,
} from "./types";

type ApiResponse<T> = {
  data: T;
};

export function listTenantChecklistsFromApi(context: ChecklistApiContext): Promise<TenantChecklist[]> {
  return apiRequest<ApiResponse<TenantChecklist[]>>("/tenant/checklists", toRequestOptions(context)).then((response) => response.data);
}

export function listTenantChecklistComponentsFromApi(context: ChecklistApiContext): Promise<TenantChecklistComponentCatalogItem[]> {
  return apiRequest<ApiResponse<TenantChecklistComponentCatalogItem[]>>("/tenant/checklist-components", toRequestOptions(context)).then(
    (response) => response.data,
  );
}

// CHECKLIST P1 PR-02b — o editor abre por DEEP-LINK (/administrator/checklists/:id), então precisa
// carregar UM modelo sem depender da lista. Endpoint já existente: GET /tenant/checklists/:id.
export function getTenantChecklistFromApi(context: ChecklistApiContext, checklistId: string): Promise<TenantChecklist> {
  return apiRequest<ApiResponse<TenantChecklist>>(
    `/tenant/checklists/${encodeURIComponent(checklistId)}`,
    toRequestOptions(context),
  ).then((response) => response.data);
}

export function createTenantChecklistFromApi(
  context: ChecklistApiContext,
  input: CreateTenantChecklistInput,
): Promise<TenantChecklist> {
  return apiRequest<ApiResponse<TenantChecklist>>("/tenant/checklists", {
    ...toRequestOptions(context),
    method: "POST",
    body: input,
  }).then((response) => response.data);
}

export function updateTenantChecklistFromApi(
  context: ChecklistApiContext,
  checklistId: string,
  input: UpdateTenantChecklistInput,
): Promise<TenantChecklist> {
  return apiRequest<ApiResponse<TenantChecklist>>(`/tenant/checklists/${checklistId}`, {
    ...toRequestOptions(context),
    method: "PATCH",
    body: input,
  }).then((response) => response.data);
}

// B-SAN3-22 — publicar leva o `updatedAt` da última leitura; se alguém gravou depois, o servidor responde 409.
export function publishTenantChecklistFromApi(
  context: ChecklistApiContext,
  checklistId: string,
  expectedUpdatedAt: string,
  applicability: readonly ApplicabilityRuleInput[] = [],
): Promise<TenantChecklist> {
  return apiRequest<ApiResponse<TenantChecklist>>(`/tenant/checklists/${checklistId}/publish`, {
    ...toRequestOptions(context),
    method: "POST",
    body: { expectedUpdatedAt, ...(applicability.length > 0 ? { applicability } : {}) },
  }).then((response) => response.data);
}

export function listApplicabilityRulesFromApi(context: ChecklistApiContext): Promise<ApplicabilityRule[]> {
  return apiRequest<ApiResponse<ApplicabilityRule[]>>("/tenant/checklists/applicability", toRequestOptions(context)).then(
    (response) => response.data,
  );
}

export function createApplicabilityRuleFromApi(
  context: ChecklistApiContext,
  templateId: string,
  rule: ApplicabilityRuleInput,
): Promise<ApplicabilityRule> {
  return apiRequest<ApiResponse<ApplicabilityRule>>("/tenant/checklists/applicability", {
    ...toRequestOptions(context),
    method: "POST",
    body: { ...rule, templateId },
  }).then((response) => response.data);
}

export function updateApplicabilityRuleFromApi(
  context: ChecklistApiContext,
  ruleId: string,
  patch: ApplicabilityRulePatch,
): Promise<ApplicabilityRule> {
  return apiRequest<ApiResponse<ApplicabilityRule>>(`/tenant/checklists/applicability/${encodeURIComponent(ruleId)}`, {
    ...toRequestOptions(context),
    method: "PATCH",
    body: patch,
  }).then((response) => response.data);
}

// B-SAN3-22 (E3b-13) — arquivar não tem gesto na tela; a função fica com o contrato certo (token na query).
export function deleteTenantChecklistFromApi(context: ChecklistApiContext, checklistId: string, expectedUpdatedAt: string): Promise<void> {
  return apiRequest<void>(`/tenant/checklists/${checklistId}?expectedUpdatedAt=${encodeURIComponent(expectedUpdatedAt)}`, {
    ...toRequestOptions(context),
    method: "DELETE",
  });
}

function toRequestOptions(context: ChecklistApiContext) {
  return {
    token: context.token,
    tenantId: context.tenantId,
    branchId: context.branchId,
    role: context.role,
    permissions: context.permissions,
  };
}
