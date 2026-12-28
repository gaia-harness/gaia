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
  {defaultDuration, id}: {defaultDuration: number; id?: string}
) => {
  const {description, duration, message}: Partial<ToastMessage> =
    typeof payload === 'string' ? {message: payload} : payload;

  // A payload with no message (absent or empty) promotes its description to
  // the title. Without a caller's id the payload's JSON is the id, so a repeat
  // updates the live toast in place.
  const hasMessage = !!message;

  return toast.add({
    description: hasMessage ? description : undefined,
    id: id ?? JSON.stringify(payload),
    timeout: duration ?? defaultDuration,
    title: hasMessage ? message : description,
    type,
  });
};

export const notify = {
  dismiss: (id: string): void => {
    toast.close(id);
  },
  error: (payload: Partial<ToastMessage> | string, id?: string): string =>
    showToast('error', payload, {defaultDuration: DEFAULT_ERROR_DURATION, id}),
  info: (payload: Partial<ToastMessage> | string): string =>
    showToast('info', payload, {defaultDuration: DEFAULT_DURATION}),
  success: (payload: Partial<ToastMessage> | string): string =>
    showToast('success', payload, {defaultDuration: DEFAULT_DURATION}),
  warning: (payload: Partial<ToastMessage> | string): string =>
    showToast('warning', payload, {defaultDuration: DEFAULT_DURATION}),
};

type ErrorMessage = {close: () => void; show: (options: ToastOptions) => void};

type ToastOptions = Parameters<typeof toast.add>[0];

/** One error toast that stays up, updated in place, until it is closed. */
export const createErrorMessage = (): ErrorMessage => {
  let openId: string | undefined;

  return {
    close: () => {
      if (openId !== undefined) toast.close(openId);
    },
    show: (options) => {
      // A closed toast gets a new id: a reused one can keep its element.
      openId = toast.add({
        ...options,
        id: openId,
        onClose: () => {
          openId = undefined;
        },
        timeout: 0,
        type: 'error',
      });
    },
  };
};
