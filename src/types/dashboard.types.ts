export interface DashboardEventSummary {
  event_id: number;
  title: string;
  tickets_sold: number;
  total_orders: number;
  revenue: string;
}

export interface DashboardSummary {
  tickets_sold: number;
  total_orders: number;
  successful_payments: number;
  total_revenue: string;
  pending_orders: number;
  pending_verification_payments: number;
  per_event: DashboardEventSummary[];
}

export interface DashboardRepository {
  summary(now: Date): Promise<DashboardSummary>;
}
