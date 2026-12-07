import crypto from "crypto";
import type { z } from "zod";
import { env } from "../../config/env.js";
import {
  AI_INTERNAL_KEY_HEADER,
  AI_REQUEST_ID_HEADER,
  AI_STUB_MODE_HEADER,
  nlpChatRequestSchema,
  nlpChatResponseSchema,
  recommendHybridRequestSchema,
  recommendHybridResponseSchema,
  logisticsSuggestRequestSchema,
  logisticsSuggestResponseSchema,
  rfqMatchRequestSchema,
  rfqMatchResponseSchema,
  type NlpChatRequest,
  type NlpChatResponse,
  type RecommendHybridRequest,
  type RecommendHybridResponse,
  type LogisticsSuggestRequest,
  type LogisticsSuggestResponse,
  type RfqMatchRequest,
  type RfqMatchResponse,
} from "./ai.contract.js";

export type BreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface AiMetrics {
  enabled: boolean;
  breakerState: BreakerState;
  calls: number;
  failures: number;
  fallbacks: number;
  avgLatencyMs: number;
  lastSuccessAt: string | null;
}

export class AiClientError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status?: number
  ) {
    super(message);
    this.name = "AiClientError";
  }
}

export class AiDisabledError extends AiClientError {
  constructor(message = "AI service is disabled") {
    super(message, "AI_DISABLED", 503);
    this.name = "AiDisabledError";
  }
}

export class AiBreakerOpenError extends AiClientError {
  constructor(message = "AI circuit breaker is OPEN") {
    super(message, "AI_BREAKER_OPEN", 503);
    this.name = "AiBreakerOpenError";
  }
}

export class AiTimeoutError extends AiClientError {
  constructor(message = "AI service request timed out") {
    super(message, "AI_TIMEOUT", 504);
    this.name = "AiTimeoutError";
  }
}

export class AiNetworkError extends AiClientError {
  constructor(message: string) {
    super(message, "AI_NETWORK_ERROR", 502);
    this.name = "AiNetworkError";
  }
}

export class AiHttpError extends AiClientError {
  constructor(status: number, message: string) {
    super(`AI service HTTP ${status}: ${message}`, "AI_HTTP_ERROR", status);
    this.name = "AiHttpError";
  }
}

export class AiValidationError extends AiClientError {
  constructor(public readonly zodError: z.ZodError) {
    super("AI service response failed schema validation", "AI_VALIDATION_ERROR", 502);
    this.name = "AiValidationError";
  }
}

export class AiClient {
  private breakerState: BreakerState = "CLOSED";
  private consecutiveFailures = 0;
  private cooldownUntil = 0;

  private calls = 0;
  private failures = 0;
  private fallbacks = 0;
  private totalLatencyMs = 0;
  private successfulCalls = 0;
  private lastSuccessAt: string | null = null;

  public getBreakerState(): BreakerState {
    if (this.breakerState === "OPEN" && Date.now() >= this.cooldownUntil) {
      this.breakerState = "HALF_OPEN";
    }
    return this.breakerState;
  }

  public getMetrics(): AiMetrics {
    const currentState = this.getBreakerState();
    return {
      enabled: env.AI_ENABLED,
      breakerState: currentState,
      calls: this.calls,
      failures: this.failures,
      fallbacks: this.fallbacks,
      avgLatencyMs:
        this.successfulCalls > 0 ? Math.round(this.totalLatencyMs / this.successfulCalls) : 0,
      lastSuccessAt: this.lastSuccessAt,
    };
  }

  public recordFallback(): void {
    this.fallbacks += 1;
  }

  public resetForTest(): void {
    this.breakerState = "CLOSED";
    this.consecutiveFailures = 0;
    this.cooldownUntil = 0;
    this.calls = 0;
    this.failures = 0;
    this.fallbacks = 0;
    this.totalLatencyMs = 0;
    this.successfulCalls = 0;
    this.lastSuccessAt = null;
  }

  public async executeRequest<T>(
    endpoint: string,
    payload: unknown,
    schema: z.ZodType<T>,
    stubMode?: string
  ): Promise<T> {
    this.calls += 1;

    if (!env.AI_ENABLED) {
      throw new AiDisabledError();
    }

    const state = this.getBreakerState();
    if (state === "OPEN") {
      throw new AiBreakerOpenError();
    }

    const startTime = Date.now();
    const requestId = crypto.randomUUID();
    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), env.AI_TIMEOUT_MS);

    try {
      const url = `${env.AI_SERVICE_URL.replace(/\/+$/, "")}${endpoint}`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        [AI_INTERNAL_KEY_HEADER]: env.AI_SERVICE_API_KEY,
        [AI_REQUEST_ID_HEADER]: requestId,
      };
      if (stubMode) {
        headers[AI_STUB_MODE_HEADER] = stubMode;
      }

      let response: Response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          throw new AiTimeoutError();
        }
        throw new AiNetworkError(err instanceof Error ? err.message : String(err));
      }

      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        throw new AiHttpError(response.status, errorText);
      }

      let json: unknown;
      try {
        json = await response.json();
      } catch {
        throw new AiClientError("Failed to parse AI service JSON response", "AI_INVALID_JSON", 502);
      }

      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        throw new AiValidationError(parsed.error);
      }

      // Success handling
      const latency = Date.now() - startTime;
      this.handleSuccess(latency);
      return parsed.data;
    } catch (err) {
      this.handleFailure();
      throw err;
    } finally {
      clearTimeout(timeoutTimer);
    }
  }

  private handleSuccess(latencyMs: number): void {
    this.consecutiveFailures = 0;
    this.breakerState = "CLOSED";
    this.successfulCalls += 1;
    this.totalLatencyMs += latencyMs;
    this.lastSuccessAt = new Date().toISOString();
  }

  private handleFailure(): void {
    this.failures += 1;
    this.consecutiveFailures += 1;

    const state = this.getBreakerState();
    if (state === "HALF_OPEN") {
      // In HALF_OPEN, single failure flips breaker back to OPEN
      this.breakerState = "OPEN";
      this.cooldownUntil = Date.now() + env.AI_BREAKER_COOLDOWN_MS;
    } else if (state === "CLOSED" && this.consecutiveFailures >= env.AI_BREAKER_FAILURES) {
      this.breakerState = "OPEN";
      this.cooldownUntil = Date.now() + env.AI_BREAKER_COOLDOWN_MS;
    }
  }

  // Contract Endpoint Methods

  public async postNlpChat(payload: NlpChatRequest, stubMode?: string): Promise<NlpChatResponse> {
    nlpChatRequestSchema.parse(payload);
    return this.executeRequest<NlpChatResponse>(
      "/nlp/chat",
      payload,
      nlpChatResponseSchema,
      stubMode
    );
  }

  public async postRecommendHybrid(
    payload: RecommendHybridRequest,
    stubMode?: string
  ): Promise<RecommendHybridResponse> {
    recommendHybridRequestSchema.parse(payload);
    return this.executeRequest<RecommendHybridResponse>(
      "/recommend/hybrid",
      payload,
      recommendHybridResponseSchema,
      stubMode
    );
  }

  public async postLogisticsSuggest(
    payload: LogisticsSuggestRequest,
    stubMode?: string
  ): Promise<LogisticsSuggestResponse> {
    logisticsSuggestRequestSchema.parse(payload);
    return this.executeRequest<LogisticsSuggestResponse>(
      "/logistics/suggest",
      payload,
      logisticsSuggestResponseSchema,
      stubMode
    );
  }

  public async postRfqMatch(
    payload: RfqMatchRequest,
    stubMode?: string
  ): Promise<RfqMatchResponse> {
    rfqMatchRequestSchema.parse(payload);
    return this.executeRequest<RfqMatchResponse>(
      "/rfq/match",
      payload,
      rfqMatchResponseSchema,
      stubMode
    );
  }
}

export const aiClient = new AiClient();
