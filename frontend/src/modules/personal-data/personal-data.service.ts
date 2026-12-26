// Os pedidos da própria pessoa. Nenhum leva id de pessoa nem de organização: o servidor tira os dois da sessão.
import { apiData } from "../../services/api/client";
import { readPersonalData, type PersonalDataPending, type PersonalValues } from "./personal-data";

export type IssuedSession = {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly must_change_password: boolean;
};

export type PersonalDataSaved = {
  readonly completed: boolean;
  readonly pending: PersonalDataPending | null;
  readonly session?: IssuedSession;
};

export async function patchPersonalData(patch: PersonalValues): Promise<PersonalDataSaved> {
  const data = await apiData<{ completed: boolean; personalData: unknown; session?: IssuedSession }>("/users/me/personal-data", {
    method: "PATCH",
    body: patch,
  });
  return { completed: data.completed === true, pending: readPersonalData(data.personalData), session: data.session };
}

export async function getMyPersonalData(): Promise<PersonalDataPending | null> {
  const data = await apiData<{ personalData?: unknown }>("/me");
  return readPersonalData(data.personalData);
}
