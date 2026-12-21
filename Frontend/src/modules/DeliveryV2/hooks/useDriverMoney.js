import { useEffect, useState } from "react";
import useMoney from "@/shared/payments/money";
import { deliveryAPI } from "@food/api";

let knownScope = null;

const idOf = (v) => (v && typeof v === "object" ? v._id || v.id : v) || null;

/**
 * `useMoney()` for the driver app: amounts are shown in the currency of the city the driver works in (their main zone's
 * city, as set by the admin on City & sub-zones). Only a driver without any zone falls back to their phone's country.
 * Same shape as `useMoney`.
 */
export default function useDriverMoney() {
  const [scope, setScope] = useState(knownScope || {});
  useEffect(() => {
    if (knownScope) return undefined;
    let alive = true;
    deliveryAPI
      .getProfile()
      .then((res) => {
        const profile = res?.data?.data?.profile || {};
        const zoneId = idOf(profile.primaryZoneId) || idOf((profile.zoneIds || [])[0]);
        const next = zoneId ? { zoneId: String(zoneId) } : profile.countryCode ? { dialCode: profile.countryCode } : null;
        if (!next) return;
        knownScope = next;
        if (alive) setScope(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return useMoney(scope);
}
