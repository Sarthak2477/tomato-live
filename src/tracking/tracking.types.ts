export type TrackingEventType =
  | 'snapshot'
  | 'order_update'
  | 'location_update'
  | 'heartbeat';

export interface RiderLocation {
  lat: number;
  lng: number;
  updatedAt: string;
}

export interface EtaBreakdown {
  riderToRestaurantMinutes: number | null;
  restaurantToCustomerMinutes: number | null;
  remainingPrepMinutes: number;
}

export interface EtaResult {
  minutes: number | null;
  estimatedDeliveryAt: string | null;
  reason?: string;
  breakdown?: EtaBreakdown;
}

export interface TrackingEvent {
  type: TrackingEventType;
  orderId: string;
  timestamp: string;
  data: Record<string, unknown>;
}
