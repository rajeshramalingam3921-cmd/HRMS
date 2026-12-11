import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ApiError } from './api';

export const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

/** A mutation that keeps the server's message and per-field errors for the form that triggered it. */
export function useSubmit<R, V = void>(fn: (v: V) => Promise<R>, onSuccess?: (r: R, v: V) => void) {
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const m = useMutation({
    mutationFn: fn,
    onMutate: () => { setError(null); setErrors({}); },
    onSuccess,
    onError: (e) => {
      if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e));
    },
  });
  return { ...m, error, errors, reset: () => { setError(null); setErrors({}); m.reset(); } };
}

/** Converts a local date-time input value (YYYY-MM-DDTHH:mm) in the browser's zone to an ISO string with offset. */
export function localInputToIso(v: string) {
  return v ? new Date(v).toISOString() : '';
}
