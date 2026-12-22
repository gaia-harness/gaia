import type {ToastMessage} from 'remix-toast';
// eslint-disable-next-line import-x/no-restricted-paths -- notify drives the toast manager the root Toaster renders, so it imports the manager from the ui layer
import {toast} from '~/components/ui/toast';

const DEFAULT_DURATION = 5000;
// Error notifications stay up longer so there is time to read them.
const DEFAULT_ERROR_DURATION = 30_000;

export const NOTIFY_TYPES = ['error', 'info', 'success', 'warning'] as const;

type NotifyType = (typeof NOTIFY_TYPES)[number];

const showToast = (
  type: NotifyType,
  payload: Partial<ToastMessage> | string,
  defaultDuration: number
) => {
  const {description, duration, message}: Partial<ToastMessage> =
    typeof payload === 'string' ? {message: payload} : payload;

  // A payload with no message (absent or empty) promotes its description to
  // the title. The payload's JSON is the id, so a repeat updates the live
  // toast in place.
  const hasMessage = Boolean(message);

  return toast.add({
    description: hasMessage ? description : undefined,
    id: JSON.stringify(payload),
    timeout: duration ?? defaultDuration,
    title: hasMessage ? message : description,
    type,
  });
};

export const notify = {
  error: (payload: Partial<ToastMessage> | string): string =>
    showToast('error', payload, DEFAULT_ERROR_DURATION),
  info: (payload: Partial<ToastMessage> | string): string =>
    showToast('info', payload, DEFAULT_DURATION),
  success: (payload: Partial<ToastMessage> | string): string =>
    showToast('success', payload, DEFAULT_DURATION),
  warning: (payload: Partial<ToastMessage> | string): string =>
    showToast('warning', payload, DEFAULT_DURATION),
};
