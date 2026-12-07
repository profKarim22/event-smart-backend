import type { Request, Response, NextFunction } from "express";

const MAX_HISTORY = 1000;
const durations: number[] = [];
let totalRequests = 0;
const statusCounts = {
  "2xx": 0,
  "3xx": 0,
  "4xx": 0,
  "5xx": 0,
  other: 0,
};

/**
 * In-memory request metrics middleware.
 * Tracks total requests, status codes by class, and response time percentiles
 * over the last 1,000 requests. Resets on process restart.
 */
export function requestMetricsMiddleware(_req: Request, res: Response, next: NextFunction) {
  const start = process.hrtime();
  totalRequests++;

  res.on("finish", () => {
    const diff = process.hrtime(start);
    const ms = diff[0] * 1000 + diff[1] / 1e6;

    if (durations.length >= MAX_HISTORY) {
      durations.shift();
    }
    durations.push(ms);

    const status = res.statusCode;
    if (status >= 200 && status < 300) {
      statusCounts["2xx"]++;
    } else if (status >= 300 && status < 400) {
      statusCounts["3xx"]++;
    } else if (status >= 400 && status < 500) {
      statusCounts["4xx"]++;
    } else if (status >= 500 && status < 600) {
      statusCounts["5xx"]++;
    } else {
      statusCounts.other++;
    }
  });

  next();
}

export function getRequestMetrics() {
  let avgMs = 0;
  let p95Ms = 0;

  if (durations.length > 0) {
    const sum = durations.reduce((acc, d) => acc + d, 0);
    avgMs = Number((sum / durations.length).toFixed(2));

    const sorted = [...durations].sort((a, b) => a - b);
    const p95Index = Math.min(Math.floor(sorted.length * 0.95), sorted.length - 1);
    p95Ms = Number(sorted[p95Index].toFixed(2));
  }

  return {
    total: totalRequests,
    byStatusClass: {
      "2xx": statusCounts["2xx"],
      "3xx": statusCounts["3xx"],
      "4xx": statusCounts["4xx"],
      "5xx": statusCounts["5xx"],
    },
    avgMs,
    p95Ms,
  };
}

