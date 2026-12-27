import type { EtaResult } from '../tracking/tracking.types.js';

export type DelayReason =
  | 'PAYMENT_PENDING'
  | 'RESTAURANT_SLOW'
  | 'NO_RIDER'
  | 'OFFER_TIMEOUTS'
  | 'RIDER_OFFLINE'
  | 'RIDER_EN_ROUTE'
  | 'NOT_LATE';

export interface DelayClassificationInput {
  order: {
    status: string;
    paymentStatus?: string | null;
    estimatedReadyAt?: Date | string | null;
    hasActiveAssignment?: boolean;
    assignments?: { status: string }[];
  };
  timeline: { toStatus: string }[];
  attempts: { status: string }[];
  eta: EtaResult | null;
  riderLastSeen?: Date | null;
}

export interface SupportFacts {
  order: {
    id: string;
    status: string;
    total: string;
    paymentStatus: string | null;
  };
  myOrders: unknown[];
  timeline: unknown[];
  dispatchAttempts: unknown[];
  eta: EtaResult | null;
  delayReason: DelayReason;
}

export interface SupportChatResponse {
  answer: string;
  facts: SupportFacts;
  source: 'groq' | 'template';
}
