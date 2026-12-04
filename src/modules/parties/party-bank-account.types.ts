import { PartyError } from "./party.types.js";

export type PartyBankAccountStatus = "PENDING_CONFIRMATION" | "CONFIRMED" | "INACTIVE";
export type PartyBankAccount = {
  readonly id: string;
  readonly tenantId: string;
  readonly partyId: string;
  readonly bankCode: string;
  readonly agency: string;
  readonly agencyDigit: string;
  readonly account: string;
  readonly accountDigit: string;
  readonly accountType: "CHECKING" | "SAVINGS" | "PAYMENT";
  readonly status: PartyBankAccountStatus;
  readonly proposedBy: string;
  readonly confirmedBy?: string;
  readonly confirmedAt?: Date;
  readonly deactivatedAt?: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};
export type CreatePartyBankAccountInput = Omit<PartyBankAccount, "id" | "status" | "confirmedBy" | "confirmedAt" | "deactivatedAt" | "createdAt" | "updatedAt">;
export type PartyBankAccountEvent = { readonly id:string; readonly accountId:string; readonly action:"CREATED"|"CONFIRMED"|"DEACTIVATED"; readonly fromStatus?:PartyBankAccountStatus; readonly toStatus:PartyBankAccountStatus; readonly actorId:string; readonly reason?:string; readonly createdAt:Date };

export class PartyBankAccountError extends PartyError {
  constructor(statusCode:number,code:string,reason:string,message:string){super(statusCode,code,reason,message);this.name="PartyBankAccountError";}
}
