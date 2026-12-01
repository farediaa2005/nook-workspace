/** Makes a value safe to put inside HTML text or a quoted attribute: & < > " ' become entities. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * A copy of an object where every string (also inside arrays and nested objects) is escaped;
 * numbers, booleans and null stay as they are. Used on data that is written into an HTML page
 * as a string (the printed invoice), so a name like "<script>…" shows as text and never runs.
 */
export function escapeHtmlDeep<T>(value: T): T {
  if (typeof value === 'string') return escapeHtml(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => escapeHtmlDeep(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = escapeHtmlDeep(v);
    return out as T;
  }
  return value;
}
