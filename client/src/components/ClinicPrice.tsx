// The Clinic tier's annual list price in force ("$1,249"), for product pages that say "in Clinic (X/yr) and above" or
// "From X/yr". The figure comes from the server's list (client/src/lib/priceList.ts; shared/pricing.ts), never typed.
import { usePriceList } from "@/lib/priceList";
import { usd } from "@shared/pricing";

export function ClinicPrice() {
  return <>{usd(usePriceList().tiers.waived.annual)}</>;
}
