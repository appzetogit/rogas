import mongoose from 'mongoose';

/**
 * Home-screen banners of the customer app (PRD §16.12 "Banners"). Shown only while active, inside their dates and in their
 * cities; the app shows no banner area at all when none applies.
 */
const bannerSchema = new mongoose.Schema(
    {
        /** Title / subtitle per language code ({ en, pl, de, ru, uk }); the app falls back to English. */
        title: { type: Map, of: String, default: {} },
        subtitle: { type: Map, of: String, default: {} },
        imageUrl: { type: String, required: true },
        imagePublicId: { type: String, default: '' },
        /** Where a tap leads: nothing, a vendor's plans, the plans list, single meals, the pantry, or a web address. */
        linkType: { type: String, enum: ['none', 'vendor', 'plans', 'single_meal', 'pantry', 'url'], default: 'none' },
        linkValue: { type: String, default: '', trim: true },
        /** Empty = every city. */
        cityIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'AdminCity' }],
        startAt: { type: Date, default: null },
        endAt: { type: Date, default: null },
        sortOrder: { type: Number, default: 0 },
        isActive: { type: Boolean, default: true },
        createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null }
    },
    { collection: 'dmb_banners', timestamps: true }
);
bannerSchema.index({ isActive: 1, sortOrder: 1 });

export const DMBBanner = mongoose.models.DMBBanner || mongoose.model('DMBBanner', bannerSchema);
