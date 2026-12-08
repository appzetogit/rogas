import express from 'express';
import customerRoutes from './customer/customer.routes.js';
import vendorExtraRoutes from './vendor/vendorExtra.routes.js';
import driverExtraRoutes from './tracking/driverExtra.routes.js';
import codRoutes from './cod/cod.routes.js';
import { loyaltyRouter } from './loyalty/loyalty.routes.js';

/**
 * Amendment v2 Extra — app-facing endpoints (customer, vendor, driver). Mounted at /api/v1/dmb after the original
 * DailyMealBox routers, so only paths those routers do not handle reach here. Each route applies its own auth.
 */
const router = express.Router();
router.use(customerRoutes);
router.use(codRoutes);
router.use(loyaltyRouter);
router.use(vendorExtraRoutes);
router.use(driverExtraRoutes);

export default router;
