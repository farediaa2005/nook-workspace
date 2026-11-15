/**
 * Direct cafe sales recorded before POST /api/CafeSales existed were stored as one shift line each,
 * listing the products in a fixed format. The cafe statistics still read those older lines back:
 *   "بيع مباشر: قهوة تركي ×4 | كرواسون ×1"
 */
export const CAFE_SALE_MARKER = 'بيع مباشر:';

export interface CafeSaleItem {
  name: string;
  quantity: number;
}

/** The products of a direct cafe sale, or [] when the description is not one. */
export function parseCafeSaleDescription(description: string | null | undefined): CafeSaleItem[] {
  const text = description || '';
  const at = text.indexOf(CAFE_SALE_MARKER);
  if (at < 0) return [];
  return text
    .slice(at + CAFE_SALE_MARKER.length)
    .split('|')
    .map((part) => part.trim().match(/^(.+?)\s*×\s*(\d+)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ name: m[1].trim(), quantity: Number(m[2]) }));
}
