import { apiRequest } from "../../../services/api/client";
import type { AuctionApiContext } from "../auction/auction.types";

export type Auctioneer = { id: string; branchId: string | null; name: string; registrationNumber: string | null; email?: string | null; status: "ACTIVE" | "INACTIVE"; canEdit: boolean };
export type AuctioneerFields = { name: string; branch_id: string; registration_number: string; email: string };
const path = "/letter-cadastros/auctioneers";
export const listAuctioneers = async (context: AuctionApiContext, signal: AbortSignal) =>
  (await apiRequest<{ data: Auctioneer[] }>(path, { ...context, signal })).data;
export const auctioneerBranches = async (context: AuctionApiContext, signal: AbortSignal) =>
  (await apiRequest<{ data: { id: string; name: string }[] }>(`${path}/branches`, { ...context, signal })).data;
export async function saveAuctioneer(context: AuctionApiContext, fields: AuctioneerFields, id?: string) {
  await apiRequest(id ? `${path}/${encodeURIComponent(id)}` : path, { ...context, method: id ? "PATCH" : "POST", body: fields });
}
export async function deactivateAuctioneer(context: AuctionApiContext, id: string) {
  await apiRequest(`${path}/${encodeURIComponent(id)}`, { ...context, method: "DELETE" });
}
