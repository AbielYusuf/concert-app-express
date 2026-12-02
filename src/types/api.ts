export interface PaginationMeta {
  page: number;
  per_page: number;
  total: number;
}

export interface ApiSuccess<T> {
  success: true;
  message: string;
  data: T;
  meta?: PaginationMeta;
}

export interface ApiFailure {
  success: false;
  message: string;
}

export type ApiEnvelope<T> = ApiSuccess<T> | ApiFailure;

export interface HealthData {
  database: 'connected' | 'disconnected';
}
