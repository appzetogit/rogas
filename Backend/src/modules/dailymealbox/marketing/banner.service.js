import mongoose from 'mongoose';
import { DMBBanner } from './banner.model.js';

export class BannerError extends Error {
    constructor(message, code = 'BANNER_INVALID', statusCode = 400) {
        super(message);
        this.name = 'BannerError';
        this.code = code;
        this.statusCode = statusCode;
    }
}

const LANGS = ['en', 'pl', 'de', 'ru', 'uk'];
const LINK_TYPES = ['none', 'vendor', 'plans', 'single_meal', 'pantry', 'url'];

const texts = (raw) => {
    let obj = raw;
    if (typeof obj === 'string') {
        try { obj = JSON.parse(obj); } catch { obj = { en: obj }; }
    }
    const out = {};
    for (const l of LANGS) {
        const v = String(obj?.[l] ?? '').trim().slice(0, 120);
        if (v) out[l] = v;
    }
    return out;
};

const clean = (body = {}, existing = null) => {
    const out = {};
    if (body.title !== undefined) out.title = texts(body.title);
    if (body.subtitle !== undefined) out.subtitle = texts(body.subtitle);
    const title = out.title ?? (existing?.title ? Object.fromEntries(existing.title) : {});
    if (!title.en && !Object.keys(title).length) throw new BannerError('Enter a title (at least in English)');
    if (body.linkType !== undefined) {
        if (!LINK_TYPES.includes(body.linkType)) throw new BannerError('Choose where the banner leads');
        out.linkType = body.linkType;
    }
    if (body.linkValue !== undefined) out.linkValue = String(body.linkValue || '').trim().slice(0, 500);
    const linkType = out.linkType ?? existing?.linkType ?? 'none';
    const linkValue = out.linkValue ?? existing?.linkValue ?? '';
    if (linkType === 'vendor' && !mongoose.Types.ObjectId.isValid(linkValue)) throw new BannerError('Choose the vendor the banner opens');
    if (linkType === 'url' && !/^https:\/\/\S+$/i.test(linkValue)) throw new BannerError('Enter a web address starting with https://');
    if (body.cityIds !== undefined) {
        let ids = body.cityIds;
        if (typeof ids === 'string') { try { ids = JSON.parse(ids); } catch { ids = ids.split(','); } }
        out.cityIds = (Array.isArray(ids) ? ids : []).filter((c) => mongoose.Types.ObjectId.isValid(String(c)));
    }
    for (const f of ['startAt', 'endAt']) {
        if (body[f] === undefined) continue;
        if (body[f] === '' || body[f] === null || body[f] === 'null') { out[f] = null; continue; }
        const d = new Date(body[f]);
        if (Number.isNaN(d.getTime())) throw new BannerError('Invalid date');
        out[f] = d;
    }
    const start = out.startAt !== undefined ? out.startAt : existing?.startAt;
    const end = out.endAt !== undefined ? out.endAt : existing?.endAt;
    if (start && end && end < start) throw new BannerError('The end date must be after the start date');
    if (body.sortOrder !== undefined) out.sortOrder = Math.max(0, Math.floor(Number(body.sortOrder) || 0));
    if (body.isActive !== undefined) out.isActive = body.isActive === true || body.isActive === 'true';
    return out;
};

const toJson = (b) => ({
    ...b,
    title: b.title instanceof Map ? Object.fromEntries(b.title) : b.title || {},
    subtitle: b.subtitle instanceof Map ? Object.fromEntries(b.subtitle) : b.subtitle || {}
});

export const listBannersAdmin = async () => (await DMBBanner.find({}).sort({ sortOrder: 1, createdAt: -1 }).lean()).map(toJson);

export const createBanner = async (body, { imageUrl, imagePublicId = '' } = {}, adminId = null) => {
    if (!imageUrl) throw new BannerError('Upload the banner image');
    const data = clean(body);
    if (!data.title || !Object.keys(data.title).length) throw new BannerError('Enter a title (at least in English)');
    return toJson((await DMBBanner.create({ ...data, imageUrl, imagePublicId, createdBy: adminId, updatedBy: adminId })).toObject());
};

export const updateBanner = async (id, body, image = null, adminId = null) => {
    if (!mongoose.Types.ObjectId.isValid(String(id))) throw new BannerError('Banner not found', 'NOT_FOUND', 404);
    const existing = await DMBBanner.findById(id).lean();
    if (!existing) throw new BannerError('Banner not found', 'NOT_FOUND', 404);
    const data = clean(body, existing);
    if (image?.imageUrl) Object.assign(data, { imageUrl: image.imageUrl, imagePublicId: image.imagePublicId || '' });
    const saved = await DMBBanner.findByIdAndUpdate(id, { $set: { ...data, updatedBy: adminId } }, { new: true }).lean();
    return { banner: toJson(saved), replacedPublicId: image?.imageUrl ? existing.imagePublicId : '' };
};

export const deleteBanner = async (id) => {
    if (!mongoose.Types.ObjectId.isValid(String(id))) throw new BannerError('Banner not found', 'NOT_FOUND', 404);
    const b = await DMBBanner.findByIdAndDelete(id).lean();
    if (!b) throw new BannerError('Banner not found', 'NOT_FOUND', 404);
    return { imagePublicId: b.imagePublicId || '' };
};

/** Banners a customer in `cityId` sees now: active, inside their dates, for every city or theirs, in admin order. */
export const activeBanners = async ({ cityId = null, now = new Date() } = {}) => {
    const list = await DMBBanner.find({
        isActive: true,
        $and: [
            { $or: [{ startAt: null }, { startAt: { $lte: now } }] },
            { $or: [{ endAt: null }, { endAt: { $gte: now } }] },
            { $or: [{ cityIds: { $size: 0 } }, ...(cityId ? [{ cityIds: cityId }] : [])] }
        ]
    }).sort({ sortOrder: 1, createdAt: -1 }).limit(10).lean();
    return list.map((b) => {
        const j = toJson(b);
        return { _id: j._id, title: j.title, subtitle: j.subtitle, imageUrl: j.imageUrl, linkType: j.linkType, linkValue: j.linkValue };
    });
};
