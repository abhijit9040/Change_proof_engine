export type AdapterError = {
  code: string;
  message: string;
  httpStatus?: number;
};

export type AdapterResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: AdapterError };
