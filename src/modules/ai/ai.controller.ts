import type { Request, Response } from "express";
import { ok } from "../../common/response.js";
import { aiService } from "./ai.service.js";
import {
  chatInputSchema,
  conversationsQuerySchema,
  recommendationsQuerySchema,
  logisticsSuggestInputSchema,
} from "./ai.schemas.js";

export async function chatHandler(req: Request, res: Response) {
  const input = chatInputSchema.parse(req.body);
  const result = await aiService.chat(req.user!.id, input);
  res.status(200).json(ok(result));
}

export async function listConversationsHandler(req: Request, res: Response) {
  const query = conversationsQuerySchema.parse(req.query);
  const result = await aiService.listConversations(req.user!.id, query);
  res.status(200).json(ok(result));
}

export async function getConversationHandler(req: Request, res: Response) {
  const result = await aiService.getConversation(req.user!.id, String(req.params.id));
  res.status(200).json(ok(result));
}

export async function closeConversationHandler(req: Request, res: Response) {
  const result = await aiService.closeConversation(req.user!.id, String(req.params.id));
  res.status(200).json(ok(result));
}

export async function deleteConversationHandler(req: Request, res: Response) {
  const result = await aiService.deleteConversation(req.user!.id, String(req.params.id));
  res.status(200).json(ok(result));
}

export async function getRecommendationsHandler(req: Request, res: Response) {
  const query = recommendationsQuerySchema.parse(req.query);
  const result = await aiService.getRecommendations(req.user!.id, query.limit);
  res.status(200).json(ok(result));
}

export async function suggestLogisticsHandler(req: Request, res: Response) {
  const input = logisticsSuggestInputSchema.parse(req.body);
  const result = await aiService.suggestLogistics(req.user!.id, input);
  res.status(200).json(ok(result));
}

export async function matchVendorsForRfqHandler(req: Request, res: Response) {
  const rfqId = Number(req.params.id);
  const result = await aiService.matchVendorsForRfq(req.user!.id, rfqId);
  res.status(200).json(ok(result));
}
