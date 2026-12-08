import express from 'express';
import { authMiddleware } from '../../../core/auth/auth.middleware.js';
import { requireRoles } from '../../../core/roles/role.middleware.js';
import { requirePermission } from '../../../middleware/rbac.middleware.js';
import { requireAdminRoles, audit } from '../admin/amendment.admin.routes.js';
import { myLoyalty, offerForUser, listTransactions, adjustPoints, findCustomer } from './loyalty.service.js';

const send = (fn) => async (req, res) => {
    try {
        const data = await fn(req, res);
        if (!res.headersSent) res.json({ success: true, ...data });
    } catch (err) {
        res.status(err.statusCode || 400).json({ success: false, code: err.code, message: err.message });
    }
};

const uid = (req) => req.user?.userId || req.user?._id;

/** Customer — mounted at /api/v1/dmb. */
export const loyaltyRouter = express.Router();
loyaltyRouter.get('/loyalty', authMiddleware, requireRoles('USER', 'EMPLOYEE'), send(async (req) => myLoyalty(uid(req), { page: req.query.page, limit: req.query.limit })));
/** What the customer could spend on an order of ?total= (the checkout screen's "Use points" option). */
loyaltyRouter.get('/loyalty/offer', authMiddleware, requireRoles('USER', 'EMPLOYEE'), send(async (req) => ({ offer: await offerForUser(uid(req), Number(req.query.total) || 0) })));

/** Admin — mounted at /api/v1/food/admin/dmb (admin auth applied). The rules themselves are ACM-190 in Admin controls. */
export const adminLoyaltyRouter = express.Router();
adminLoyaltyRouter.get('/loyalty/transactions', requirePermission('reports', 'view'), send(async (req) => listTransactions(req.query)));
adminLoyaltyRouter.get('/loyalty/customers', requirePermission('reports', 'view'), send(async (req) => ({ customers: await findCustomer(req.query.q) })));
adminLoyaltyRouter.post('/loyalty/adjust', requireAdminRoles('MARKETING_MANAGER'), send(async (req) => {
    const admin = { id: req.adminProfile?._id || null, email: req.adminProfile?.email || '' };
    const tx = await adjustPoints({ userId: req.body?.userId, points: req.body?.points, note: req.body?.note, admin });
    await audit(req, 'loyalty.adjust', 'FoodUser', req.body?.userId, null, { points: tx.points, balanceAfter: tx.balanceAfter }, tx.note);
    return { transaction: tx };
}));
