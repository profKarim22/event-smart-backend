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

export interface FailResponse {
  success: false;
  data: null;
  error: ApiError;
}

export type ApiResponse<T = unknown, M = unknown> = SuccessResponse<T, M> | FailResponse;

/** Build a successful response envelope. `meta` is omitted from JSON when undefined. */
export function ok<T, M = unknown>(data: T, meta?: M): SuccessResponse<T, M> {
  return { success: true, data, meta, error: null };
}

/** Build a failed response envelope. */
export function fail(code: string, message: string): FailResponse {
  return { success: false, data: null, error: { code, message } };
}
