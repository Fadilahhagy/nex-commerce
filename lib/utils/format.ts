/**
 * Format a numeric amount into Indonesian Rupiah (IDR) or USD fallback for small legacy values.
 */
export function formatPrice(amount: number, currencyFallback = false): string {
  if (currencyFallback && amount < 1000) {
    return `$${amount}`;
  }

  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(amount);
}
