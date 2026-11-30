import { isMockMode } from "../../config/env";
import { apiData } from "../../services/api/client";
import type { TenantSettingsApiContext } from "./tenant-settings.types";

export type OrganizationProfileContact = { name: string | null; email: string | null; phone: string | null };
export type OrganizationProfile = {
  legalName: string | null;
  tradeName: string | null;
  stateRegistration: string | null;
  document: string | null;
  email: string | null;
  phone: string | null;
  address: {
    postalCode: string | null;
    street: string | null;
    number: string | null;
    complement: string | null;
    district: string | null;
    city: string | null;
    cityIbge: string | null;
    state: string | null;
  };
  contact: OrganizationProfileContact;
  accountant: OrganizationProfileContact;
  updatedAt: string | null;
};

export const EMPTY_ORGANIZATION_PROFILE: OrganizationProfile = {
  legalName: null,
  tradeName: null,
  stateRegistration: null,
  document: null,
  email: null,
  phone: null,
  address: { postalCode: null, street: null, number: null, complement: null, district: null, city: null, cityIbge: null, state: null },
  contact: { name: null, email: null, phone: null },
  accountant: { name: null, email: null, phone: null },
  updatedAt: null,
};

export async function getOrganizationProfile(context: TenantSettingsApiContext): Promise<OrganizationProfile> {
  if (isMockMode()) return EMPTY_ORGANIZATION_PROFILE;
  return apiData<OrganizationProfile>("/tenant-settings/organization-profile", context);
}

export async function putOrganizationProfile(context: TenantSettingsApiContext, profile: OrganizationProfile): Promise<OrganizationProfile> {
  return apiData<OrganizationProfile>("/tenant-settings/organization-profile", { ...context, method: "PUT", body: profile });
}
