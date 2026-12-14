import { z } from 'zod';
import { ValidationError } from '../../core/auth/errors.js';

const genderEnum = z.enum(['male', 'female', 'other', 'prefer-not-to-say']);

const isoDate = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (expected YYYY-MM-DD)');

// A birth date cannot be in the future (or more than 120 years ago).
const birthDate = isoDate
    .refine((v) => v <= new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10), 'Date of birth cannot be in the future') // the customer's local "today" may be ahead of UTC
    .refine((v) => Number(v.slice(0, 4)) >= new Date().getUTCFullYear() - 120, 'Please enter a valid date of birth');

const schema = z.object({
    name: z.string().max(200).optional(),
    email: z.union([z.string().email().max(200), z.literal('')]).optional(),
    phone: z.string().max(30).optional(),
    profileImage: z.string().max(2000).optional(),
    dateOfBirth: z.union([birthDate, z.literal(''), z.null()]).optional(),
    anniversary: z.union([isoDate, z.literal(''), z.null()]).optional(),
    gender: z.union([genderEnum, z.literal('')]).optional()
});

export const validateUserProfileUpdateDto = (body) => {
    const result = schema.safeParse(body ?? {});
    if (!result.success) {
        const msg = result.error.errors[0]?.message || 'Invalid profile data';
        throw new ValidationError(msg);
    }
    return result.data;
};

