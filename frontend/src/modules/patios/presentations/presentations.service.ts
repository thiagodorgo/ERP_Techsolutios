import { apiRequest } from "../../../services/api/client";
import { adaptPresentationsResponse } from "./presentations.adapter";
import type { PresentationList, PresentationsApiContext } from "./presentations.types";

export async function fetchPresentations(context: PresentationsApiContext, query: string): Promise<PresentationList> {
  return adaptPresentationsResponse(await apiRequest<unknown>(`/impound-presentations?${query}`, context));
}
