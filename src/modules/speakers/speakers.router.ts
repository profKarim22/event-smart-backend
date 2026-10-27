import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import {
  createSpeaker,
  listOrganizerSpeakers,
  updateSpeaker,
  deleteSpeaker,
} from "./speakers.controller.js";

/**
 * Speakers library router.
 * Mounted at: /api/v1/speakers
 */
export const speakersRouter = Router();
speakersRouter.use(authenticate);

speakersRouter.post("/", requirePermission("events.create"), createSpeaker);
speakersRouter.patch("/:id", requirePermission("events.update"), updateSpeaker);
speakersRouter.delete("/:id", requirePermission("events.delete"), deleteSpeaker);

/**
 * Organizer speakers router.
 * Mounted at: /api/v1/organizer/speakers
 */
export const organizerSpeakersRouter = Router();
organizerSpeakersRouter.use(authenticate, requirePermission("events.create"));
organizerSpeakersRouter.get("/", listOrganizerSpeakers);
