import type { NotificationChannel } from "./impound.notifications.types.js";

export const DISPATCH_RESULTS = [
  "DELIVERED",
  "REFUSED",
  "ABSENT",
  "WRONG_ADDRESS",
  "OTHER",
] as const;
export type DispatchResult = (typeof DISPATCH_RESULTS)[number];

export type NotificationDispatch = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly notificationId: string;
  readonly sequence: number;
  readonly channel: NotificationChannel;
  readonly recipientPartyId?: string;
  readonly recipientRole?: string;
  readonly recipientContactId?: string;
  readonly recipientLabel?: string;
  readonly addressIsCurrent?: boolean;
  readonly arNumber?: string;
  readonly sentAt: Date;
  readonly returnedAt?: Date;
  readonly result?: DispatchResult;
  readonly resultNote?: string;
  readonly returnedBy?: string;
  readonly voidedAt?: Date;
  readonly voidedBy?: string;
  readonly voidReason?: string;
  readonly clientActionId?: string;
  readonly createdBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type DeliverySummary = {
  readonly dispatchCount: number;
  readonly openDispatches: number;
  readonly firstSentAt?: Date;
  readonly lastSentAt?: Date;
  readonly lastReturnedAt?: Date;
  readonly lastResult?: DispatchResult;
  readonly returnedUndelivered: boolean;
  readonly detailed: boolean;
};

export type OwnerArSummary = {
  readonly source: "dispatch" | "issue_without_dispatch" | "none";
  readonly firstSentAt?: Date;
  readonly lastSentAt?: Date;
  readonly lastReturnedAt?: Date;
  readonly lastResult?: DispatchResult;
  readonly arNumber?: string;
};

export type CreateDispatchInput = Omit<
  NotificationDispatch,
  | "id"
  | "sequence"
  | "createdAt"
  | "updatedAt"
  | "returnedAt"
  | "result"
  | "resultNote"
  | "returnedBy"
  | "voidedAt"
  | "voidedBy"
  | "voidReason"
>;

export type NotificationLetter = {
  readonly source: "dispatch" | "preview";
  readonly restricted: boolean;
  readonly recipient: {
    readonly roleLabel?: string;
    readonly label: string;
    readonly hasAddress: boolean;
    readonly name: string | null;
    readonly address: LetterAddress | null;
  };
  readonly restrictedReason?: "personal_data_permission_required";
};

export type LetterAddress = {
  readonly street: string;
  readonly number?: string;
  readonly complement?: string;
  readonly neighborhood?: string;
  readonly city?: string;
  readonly state?: string;
  readonly postalCode?: string;
};

export class NotificationDispatchError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "NotificationDispatchError";
  }
}
