import express from "express";

import {
  acceptVehicleConnectNotice,
  type NoticeVerifier,
  type VehicleConnectInbox,
  type VehicleNoticeDestination,
} from "./vehicle-connect-notice.service.js";

/** The composition root may mount this only with a verified provider port. */
export function createVehicleConnectNoticeRouter(
  inbox: VehicleConnectInbox, verify: NoticeVerifier, destination: VehicleNoticeDestination,
) {
  const router = express.Router();
  router.post("/", express.raw({ type: "application/json", limit: "256kb", inflate: false }), async (request, response, next) => {
    try {
      const signature = request.get("stripe-signature");
      if (!signature || !Buffer.isBuffer(request.body)) return response.sendStatus(400);
      const result = await acceptVehicleConnectNotice(inbox, verify, destination, request.body, signature);
      return response.sendStatus(result === "accepted" ? 202 : result === "review" ? 422 : 400);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
