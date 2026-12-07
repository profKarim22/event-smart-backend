export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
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
  requestId?: string;
}

export type ApiResponse<T = unknown, M = unknown, D = any> =
  SuccessResponse<T, M> | FailResponse<D>;

/** Build a successful response envelope. `meta` is omitted from JSON when undefined. */
export function ok<T, M = unknown>(data: T, meta?: M): SuccessResponse<T, M> {
  return { success: true, data, meta, error: null };
}

/** Build a failed response envelope. */
export function fail<D = null>(
  code: string,
  message: string,
  data: D = null as D,
  requestId?: string
): FailResponse<D> {
  const detailsPart = data !== null && data !== undefined ? { details: data } : {};
  if (requestId) {
    return {
      success: false,
      data,
      error: { code, message, ...detailsPart, requestId },
      requestId,
    };
  }
  return { success: false, data, error: { code, message, ...detailsPart } };
}
