export interface ApiError {
  code: string;
  message: string;
}

export interface SuccessResponse<T, M = unknown> {
  success: true;
  data: T;
  meta?: M;
  error: null;
}

export interface FailResponse<D = any> {
  success: false;
  data: D;
  error: ApiError;
}

export type ApiResponse<T = unknown, M = unknown, D = any> = SuccessResponse<T, M> | FailResponse<D>;

/** Build a successful response envelope. `meta` is omitted from JSON when undefined. */
export function ok<T, M = unknown>(data: T, meta?: M): SuccessResponse<T, M> {
  return { success: true, data, meta, error: null };
}

/** Build a failed response envelope. */
export function fail<D = null>(code: string, message: string, data: D = null as D): FailResponse<D> {
  return { success: false, data, error: { code, message } };
}
