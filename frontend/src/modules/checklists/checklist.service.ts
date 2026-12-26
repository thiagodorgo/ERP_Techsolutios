import { isMockMode } from "../../config/env";
import {
  createApplicabilityRuleFromApi,
  createTenantChecklistFromApi,
  listApplicabilityRulesFromApi,
  updateApplicabilityRuleFromApi,
  getTenantChecklistFromApi,
  listTenantChecklistComponentsFromApi,
  listTenantChecklistsFromApi,
  publishTenantChecklistFromApi,
  updateTenantChecklistFromApi,
} from "./checklist.adapter";
import {
  createMockApplicabilityRule,
  createMockTenantChecklist,
  listMockApplicabilityRules,
  updateMockApplicabilityRule,
  getMockTenantChecklist,
  listMockTenantChecklistComponents,
  listMockTenantChecklists,
  publishMockTenantChecklist,
  updateMockTenantChecklist,
} from "./checklist.mock";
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

export function listTenantChecklists(context: ChecklistApiContext): Promise<TenantChecklist[]> {
  if (isMockMode()) return listMockTenantChecklists();
  return listTenantChecklistsFromApi(context);
}

/** CHECKLIST P1 PR-02b — carga do editor por deep-link (um modelo, sem depender da lista). */
export function getTenantChecklist(context: ChecklistApiContext, checklistId: string): Promise<TenantChecklist> {
  if (isMockMode()) return getMockTenantChecklist(checklistId);
  return getTenantChecklistFromApi(context, checklistId);
}

export function listTenantChecklistComponents(context: ChecklistApiContext): Promise<TenantChecklistComponentCatalogItem[]> {
  if (isMockMode()) return listMockTenantChecklistComponents();
  return listTenantChecklistComponentsFromApi(context);
}

export function createTenantChecklist(context: ChecklistApiContext, input: CreateTenantChecklistInput): Promise<TenantChecklist> {
  if (isMockMode()) return createMockTenantChecklist(input);
  return createTenantChecklistFromApi(context, input);
}

export function updateTenantChecklist(
  context: ChecklistApiContext,
  checklistId: string,
  input: UpdateTenantChecklistInput,
): Promise<TenantChecklist> {
  if (isMockMode()) return updateMockTenantChecklist(checklistId, input);
  return updateTenantChecklistFromApi(context, checklistId, input);
}

/** B-SAN3-22 — `expectedUpdatedAt` é o `updatedAt` da última leitura (o do salvar, quando houve salvar antes). */
export function publishTenantChecklist(
  context: ChecklistApiContext,
  checklistId: string,
  expectedUpdatedAt: string,
  applicability: readonly ApplicabilityRuleInput[] = [],
): Promise<TenantChecklist> {
  if (isMockMode()) return publishMockTenantChecklist(checklistId, expectedUpdatedAt, applicability);
  return publishTenantChecklistFromApi(context, checklistId, expectedUpdatedAt, applicability);
}

export function listApplicabilityRules(context: ChecklistApiContext): Promise<ApplicabilityRule[]> {
  if (isMockMode()) return listMockApplicabilityRules();
  return listApplicabilityRulesFromApi(context);
}

export function createApplicabilityRule(
  context: ChecklistApiContext,
  templateId: string,
  rule: ApplicabilityRuleInput,
): Promise<ApplicabilityRule> {
  if (isMockMode()) return createMockApplicabilityRule(templateId, rule);
  return createApplicabilityRuleFromApi(context, templateId, rule);
}

export function updateApplicabilityRule(
  context: ChecklistApiContext,
  ruleId: string,
  patch: ApplicabilityRulePatch,
): Promise<ApplicabilityRule> {
  if (isMockMode()) return updateMockApplicabilityRule(ruleId, patch);
  return updateApplicabilityRuleFromApi(context, ruleId, patch);
}
