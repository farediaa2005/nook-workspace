/**
 * A direct cafe sale is stored on the server as one shift item (the server has no sale endpoint).
 * Its description lists the products in a fixed format so the cafe statistics can read them back:
 *   "بيع مباشر: قهوة تركي ×4 | كرواسون ×1"
 */
export const CAFE_SALE_MARKER = 'بيع مباشر:';

export interface CafeSaleItem {
  name: string;
  quantity: number;
}

export function formatCafeSaleDescription(items: CafeSaleItem[]): string {
  return `${CAFE_SALE_MARKER} ${items.map((i) => `${i.name.replace(/[|×]/g, ' ').trim()} ×${i.quantity}`).join(' | ')}`;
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
