export interface ExternalEventSearchParams {
  q: string;
  city?: string;
  category?: string;
  limit?: number;
}

export interface RawExternalEventItem {
  externalId: string;
  title: string;
  description?: string | null;
  city?: string | null;
  category?: string | null;
  startAt?: string | null;
  url?: string | null;
}

export interface SanitizedExternalEvent {
  externalId: string;
  source: "EXTERNAL";
  bookable: false;
  title: string;
  description: string | null;
  city: string | null;
  category: string | null;
  startAt: string | null;
  url: string | null;
}

export interface ExternalEventProvider {
  search(params: ExternalEventSearchParams, signal: AbortSignal): Promise<RawExternalEventItem[]>;
}

const MAX_EXTERNAL_RESULTS = 5;

function stripHtml(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const cleaned = val.replace(/<[^>]*>/g, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}

function sanitizeHttpsUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed.toLowerCase().startsWith("https://")) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function sanitizeExternalResults(raw: RawExternalEventItem[]): SanitizedExternalEvent[] {
  return raw.slice(0, MAX_EXTERNAL_RESULTS).map((item) => ({
    externalId: String(item.externalId),
    source: "EXTERNAL" as const,
    bookable: false as const,
    title: stripHtml(item.title) ?? "External Event",
    description: stripHtml(item.description),
    city: stripHtml(item.city),
    category: stripHtml(item.category),
    startAt: item.startAt ?? null,
    url: sanitizeHttpsUrl(item.url),
  }));
}

let stubCallCount = 0;

export function getExternalStubCallCount(): number {
  return stubCallCount;
}

export function resetExternalStubCallCount(): void {
  stubCallCount = 0;
}

export class LocalStubExternalEventProvider implements ExternalEventProvider {
  async search(params: ExternalEventSearchParams): Promise<RawExternalEventItem[]> {
    stubCallCount++;
    const q = params.q.trim();
    if (!q) return [];
    const city = params.city || "Cairo";
    const category = params.category || "conference";
    return [
      {
        externalId: `ext-${q.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}-1`,
        title: `${q} Global Expo`,
        description: `Partner listing for ${q} in ${city}.`,
        city,
        category,
        startAt: "2027-06-15T10:00:00.000Z",
        url: `https://events.partner.example.com/${encodeURIComponent(q)}/1`,
      },
      {
        externalId: `ext-${q.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}-2`,
        title: `${q} Community Meetup`,
        description: `External community session covering ${q}.`,
        city,
        category,
        startAt: "2027-07-01T14:00:00.000Z",
        url: `https://events.partner.example.com/${encodeURIComponent(q)}/2`,
      },
    ];
  }
}

let activeProvider: ExternalEventProvider = new LocalStubExternalEventProvider();

export function setExternalEventProvider(provider: ExternalEventProvider): void {
  activeProvider = provider;
}

export function getExternalEventProvider(): ExternalEventProvider {
  return activeProvider;
}

export async function searchExternalWithIsolation(
  params: ExternalEventSearchParams,
  timeoutMs: number
): Promise<SanitizedExternalEvent[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const raw = await Promise.race([
      activeProvider.search(params, controller.signal),
      new Promise<RawExternalEventItem[]>((_resolve, reject) => {
        controller.signal.addEventListener(
          "abort",
          () => reject(new Error("External search timed out")),
          { once: true }
        );
      }),
    ]);
    return sanitizeExternalResults(Array.isArray(raw) ? raw : []);
  } catch (err) {
    console.warn("[ExternalSearch] Provider failed or timed out, returning empty:", (err as Error)?.message);
    return [];
  } finally {
    clearTimeout(timer);
  }
}
