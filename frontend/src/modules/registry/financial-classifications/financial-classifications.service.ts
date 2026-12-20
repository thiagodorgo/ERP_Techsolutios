import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptClassificationItem, adaptClassificationList, adaptUsageReport } from "./financial-classifications.adapter";
import type {
  ClassificationApiContext,
  ClassificationItem,
  ClassificationList,
  ClassificationPayload,
  ClassificationQuery,
  ClassificationType,
  UsageReport,
} from "./financial-classifications.types";

export function buildClassificationListPath(type: ClassificationType, query: ClassificationQuery): string {
  const params = new URLSearchParams();
  if (type !== "costCenter") params.set("kind", type === "origin" ? "ORIGEM" : "HISTORICO");
  if (query.search.trim()) params.set("search", query.search.trim());
  if (query.status !== "all") params.set("is_active", String(query.status === "active"));
  params.set("limit", String(query.limit));
  params.set("offset", String(query.offset));
  return `/${type === "costCenter" ? "cost-centers" : "financial-categories"}?${params.toString()}`;
}

export function buildUsagePath(type: Exclude<ClassificationType, "history">): string {
  return type === "costCenter" ? "/cost-centers/usage" : "/financial-categories/origin-usage";
}

export async function listClassifications(context: ClassificationApiContext, type: ClassificationType, query: ClassificationQuery): Promise<ClassificationList> {
  if (isMockMode()) return { items: [], pagination: { limit: query.limit, offset: query.offset, total: 0 } };
  return adaptClassificationList(await apiRequest<unknown>(buildClassificationListPath(type, query), context), type);
}

export async function getUsage(context: ClassificationApiContext, type: Exclude<ClassificationType, "history">): Promise<UsageReport> {
  if (isMockMode()) return { months: [], items: [] };
  return adaptUsageReport(await apiRequest<unknown>(buildUsagePath(type), context));
}

export async function createClassification(context: ClassificationApiContext, type: ClassificationType, payload: ClassificationPayload): Promise<ClassificationItem | null> {
  const path = type === "costCenter" ? "/cost-centers" : "/financial-categories";
  return adaptClassificationItem(await apiRequest<unknown>(path, { ...context, method: "POST", body: payload }), type);
}

export async function updateClassification(context: ClassificationApiContext, item: ClassificationItem, patch: ClassificationPayload): Promise<ClassificationItem | null> {
  const path = item.type === "costCenter" ? `/cost-centers/${item.id}` : `/financial-categories/${item.id}`;
  return adaptClassificationItem(await apiRequest<unknown>(path, { ...context, method: "PATCH", body: patch }), item.type);
}
