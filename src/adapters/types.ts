export type AdapterError = {
  code: string;
  message: string;
};

export type AdapterResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: AdapterError };
