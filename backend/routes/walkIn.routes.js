import { Router } from "express";

import { authenticate } from "../middleware/auth.js";
import { authorize } from "../middleware/authorize.js";
import { walkInLimiter } from "../middleware/rateLimit.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { getWalkInProgram, listWalkInCheckIns, walkInCheckIn } from "../services/walkIn.service.js";

// Walk-in (no-login) check-in, e.g. the Recharge Zone QR. Public routes are
// excluded from the global apiLimiter (campus NAT shares one IP) and use
// their own walkInLimiter instead. Nothing here touches the normal
// signup / registration / event check-in flow.
export const walkInRoutes = Router();

walkInRoutes.get("/:code", walkInLimiter, asyncHandler(async (req, res) => {
  res.json({ success: true, data: getWalkInProgram(req.params.code) });
}));

walkInRoutes.post("/:code/check-in", walkInLimiter, asyncHandler(async (req, res) => {
  const data = await walkInCheckIn(req.params.code, req.body?.credential, { ip: req.ip, userAgent: req.headers["user-agent"] });
  res.json({ success: true, data });
}));

walkInRoutes.get("/:code/check-ins", authenticate, authorize("ADMIN"), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await listWalkInCheckIns(req.params.code) });
}));
