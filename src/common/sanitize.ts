/**
 * Strip HTML tags from user-supplied text and trim leading/trailing whitespace.
 */
export function stripHtml(text: string): string {
  if (!text) return "";
  return text.replace(/<[^>]*>/g, "").trim();
}

/**
 * Strip HTML tags (including unclosed tags) and trim whitespace.
 */
export function stripHtmlLoose(text: string): string {
  if (!text) return "";
  return text.replace(/<[^>]*>?/gm, "").trim();
}

/**
 * Strip HTML tags, collapse repeated whitespace to a single space, and trim.
 */
export function sanitizeSingleLineText(text: string): string {
  return stripHtml(text).replace(/\s+/g, " ").trim();
}

/**
 * Strip HTML tags from an optional string; returns null if empty or nullish.
 */
export function stripHtmlNullable(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const cleaned = stripHtml(val);
  return cleaned.length > 0 ? cleaned : null;
}

