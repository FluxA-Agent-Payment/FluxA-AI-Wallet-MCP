import { z } from 'zod';

const field = z.string().trim().min(1).max(160);
export const shippingProfile = z.object({
  email: z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/),
  delivery: z.object({
    first_name: field,
    last_name: field,
    address1: field,
    address2: field.optional(),
    city: field,
    province: field.optional(),
    postal_code: field,
    country_code: z.string().trim().regex(/^[a-zA-Z]{2}$/).toUpperCase(),
    phone: field.optional(),
  }).strict(),
}).strict();

export type ShippingProfile = z.infer<typeof shippingProfile>;

export const shippingResponse = z.object({
  success: z.literal(true),
  data: z.union([
    z.object({ source: z.null(), profile: z.null() }),
    z.object({ source: z.enum(['account_default', 'agent']), profile: shippingProfile }),
  ]),
});
