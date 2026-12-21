import { dmbExtraDriverAPI } from "../../../services/api";

/**
 * The driver's bonus offers with this week's progress, from Driver Pay → Promotions (the one driver pay system).
 * Shaped like the cards the app shows: { id, title, currentOrders, targetOrders, targetAmount, validTill, achieved }.
 * Promotions without a target (rate boosts) are paid on every delivery and show in earnings, not as offer cards.
 */
export const fetchDriverOffers = async () => {
  const res = await dmbExtraDriverAPI.promotions();
  return (res?.data?.promotions || [])
    .filter((p) => Number(p.target) > 0)
    .map((p) => ({
      id: String(p._id),
      title: p.name,
      currentOrders: Number(p.current) || 0,
      targetOrders: Number(p.target) || 0,
      targetAmount: Number(p.bonusPln) || 0,
      validTill: p.validUntil || "",
      achieved: Boolean(p.achieved),
    }));
};
