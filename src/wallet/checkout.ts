import { z } from 'zod';

const mandate = z.string().regex(/^mand_[A-Za-z0-9_-]{1,123}$/);
const paymentId = z.string().regex(/^bpp_[A-Za-z0-9_-]{1,128}$/);
const checkoutUrl = z.string().max(2048).url().refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !/\s/.test(value);
  } catch {
    return false;
  }
});

export const checkoutTokenOptions = z.object({
  mandate,
  amount: z.string().regex(/^[1-9]\d*$/).refine(value => Number.isSafeInteger(Number(value))),
  currency: z.string().regex(/^[a-zA-Z]{3}$/).toUpperCase().optional(),
  'idempotency-key': z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  'checkout-url': checkoutUrl.optional(),
  'output-file': z.string().trim().min(1).refine(value => value !== '-'),
}).strict();

export const checkoutStatusOptions = z.object({ mandate, 'payment-id': paymentId }).strict();

// Only receipt fields can reach the terminal, even if Wallet adds fields later.
export const checkoutReceipt = z.object({
  status: z.literal('ok'),
  mandateId: mandate,
  paymentId,
  paymentStatus: z.string().min(1),
  expectedAmountMinor: z.string(),
  actualAmountMinor: z.string().nullish(),
  currency: z.string(),
  merchantOrderId: z.string().nullish(),
  failureCode: z.string().nullish(),
  failureReason: z.string().nullish(),
  tokenExpiresAt: z.string().optional(),
  claimedAt: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  finalizedAt: z.string().nullish(),
});

export const issuedCheckout = checkoutReceipt.extend({
  paymentStatus: z.literal('token_issued'),
  checkoutToken: z.string().regex(/^cpt_[A-Za-z0-9_-]{1,252}$/),
  expiresAt: z.string().min(1),
});
