import type { Request, Response } from "express";
import { ok } from "../../common/response.js";
import { aiChatService } from "./ai.chat.service.js";
import { aiRecommendationsService } from "./ai.recommendations.service.js";
import { aiLogisticsService } from "./ai.logistics.service.js";
import {
  chatInputSchema,
  conversationsQuerySchema,
  recommendationsQuerySchema,
  logisticsSuggestInputSchema,
} from "./ai.schemas.js";

function getStubMode(req: Request): string | undefined {
  if (process.env.NODE_ENV === "production" || process.env.AI_STUB_MODE_PASSTHROUGH !== "true") {
    return undefined;
  }
  const mode = req.headers["x-stub-mode"];
  return typeof mode === "string" ? mode : undefined;
}

export async function chatHandler(req: Request, res: Response) {
  const input = chatInputSchema.parse(req.body);
  const result = await aiChatService.chat(req.user!.id, input, getStubMode(req));
  res.status(200).json(ok(result));
}

export async function listConversationsHandler(req: Request, res: Response) {
  const query = conversationsQuerySchema.parse(req.query);
  const result = await aiChatService.listConversations(req.user!.id, query);
  res.status(200).json(ok(result));
}

export async function getConversationHandler(req: Request, res: Response) {
  const result = await aiChatService.getConversation(req.user!.id, String(req.params.id));
  res.status(200).json(ok(result));
}

export async function closeConversationHandler(req: Request, res: Response) {
  const result = await aiChatService.closeConversation(req.user!.id, String(req.params.id));
  res.status(200).json(ok(result));
}

export async function deleteConversationHandler(req: Request, res: Response) {
  const result = await aiChatService.deleteConversation(req.user!.id, String(req.params.id));
  res.status(200).json(ok(result));
}

export async function getRecommendationsHandler(req: Request, res: Response) {
  const query = recommendationsQuerySchema.parse(req.query);
  const result = await aiRecommendationsService.getRecommendations(
    req.user!.id,
    query.limit,
    getStubMode(req)
  );
  res.status(200).json(ok(result));
}

export async function suggestLogisticsHandler(req: Request, res: Response) {
  const input = logisticsSuggestInputSchema.parse(req.body);
  const result = await aiLogisticsService.suggestLogistics(req.user!.id, input, getStubMode(req));
  res.status(200).json(ok(result));
}

export async function matchVendorsForRfqHandler(req: Request, res: Response) {
  const rfqId = Number(req.params.id);
  const result = await aiLogisticsService.matchVendorsForRfq(req.user!.id, rfqId, getStubMode(req));
  res.status(200).json(ok(result));
}
