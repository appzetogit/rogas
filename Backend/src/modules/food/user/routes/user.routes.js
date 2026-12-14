import express from 'express';
import { upload } from '../../../../middleware/upload.js';
import {
    listAddressesController,
    addAddressController,
    updateAddressController,
    deleteAddressController,
    setDefaultAddressController
} from '../controllers/userAddress.controller.js';
import {
    getCurrentUserProfileController,
    updateCurrentUserProfileController,
    uploadCurrentUserProfileImageController
} from '../controllers/userProfile.controller.js';
import {
    getUserWalletController,
    createWalletTopupOrderController
} from '../controllers/userWallet.controller.js';
import {
    getUserReferralDetailsController,
    getUserReferralStatsController
} from '../controllers/userReferral.controller.js';
import {
    createSafetyEmergencyReportController,
    listMySafetyEmergencyReportsController
} from '../controllers/userSafetyEmergency.controller.js';
import {
    createSupportTicketController,
    listMySupportTicketsController
} from '../controllers/supportTicket.controller.js';
import { deleteUserAccountController } from '../controllers/deleteAccount.controller.js';
import { 
    getDietaryPreferencesController, 
    updateDietaryPreferencesController 
} from '../controllers/dietaryPreferences.controller.js';
import { downloadInvoiceController, invoiceLinkController } from '../controllers/invoice.controller.js';

const router = express.Router();

router.get('/profile', getCurrentUserProfileController);
router.patch('/profile', updateCurrentUserProfileController);
router.post('/profile/profile-image', upload.single('file'), uploadCurrentUserProfileImageController);

// Invoice Download
router.get('/invoices/:orderId/download', downloadInvoiceController);
router.get('/invoices/:orderId/link', invoiceLinkController);

// Wallet (Bearer USER)
router.get('/wallet', getUserWalletController);
router.post('/wallet/topup/order', createWalletTopupOrderController);

// Dietary Preferences
router.get('/dietary-preferences', getDietaryPreferencesController);
router.put('/dietary-preferences', updateDietaryPreferencesController);

// Referral stats (Bearer USER)
// Favourite pantry items (the heart on an item): list the ids, or toggle one.
router.get('/favorites/pantry', async (req, res) => {
    const { FoodUser } = await import('../../../../core/users/user.model.js');
    const u = await FoodUser.findById(req.user?.userId).select('favoritePantryItems').lean();
    res.json({ success: true, itemIds: (u?.favoritePantryItems || []).map(String) });
});
router.put('/favorites/pantry/:itemId', async (req, res) => {
    const mongoose = (await import('mongoose')).default;
    if (!mongoose.Types.ObjectId.isValid(req.params.itemId)) return res.status(400).json({ success: false, message: 'Invalid item' });
    const { FoodUser } = await import('../../../../core/users/user.model.js');
    const id = new mongoose.Types.ObjectId(req.params.itemId);
    const liked = req.body?.liked !== false;
    await FoodUser.updateOne({ _id: req.user?.userId }, liked ? { $addToSet: { favoritePantryItems: id } } : { $pull: { favoritePantryItems: id } });
    res.json({ success: true, liked });
});
router.get('/referrals/stats', getUserReferralStatsController);
router.get('/referrals/details', getUserReferralDetailsController);

// Safety / Emergency reports (Bearer USER)
router.post('/safety-emergency-reports', createSafetyEmergencyReportController);
router.get('/safety-emergency-reports', listMySafetyEmergencyReportsController);

// Support tickets (Bearer USER)
router.post('/support/ticket', createSupportTicketController);
router.get('/support/my-tickets', listMySupportTicketsController);

router.get('/addresses', listAddressesController);
router.post('/addresses', addAddressController);
router.patch('/addresses/:addressId', updateAddressController);
router.delete('/addresses/:addressId', deleteAddressController);
router.patch('/addresses/:addressId/default', setDefaultAddressController);

// Delete account (Bearer USER)
router.delete('/account', deleteUserAccountController);

export default router;
