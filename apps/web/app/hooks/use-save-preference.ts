import {useTranslation} from 'react-i18next';
import {useRevalidator} from 'react-router';
import {tryCatch} from '~/utils/function';
import {notify} from '~/utils/notify';

type SavePreferenceOptions = {
  action: string;
  isSaved?: (response: Response) => boolean;
  /** Told when a save starts and when the latest one ends. */
  setPending?: (isPending: boolean) => void;
};

const isOk = (response: Response): boolean => response.ok;

// Per action, so every control that saves one preference shares one order.
const latestSaves = new Map<string, AbortController>();

// A plain `fetch`, not a React Router submission: the router replaces the page
// with the error boundary when an action fails, and reloads it when the route's
// module cannot be loaded, as happens offline.
export const useSavePreference = ({
  action,
  isSaved = isOk,
  setPending,
}: SavePreferenceOptions) => {
  const {t} = useTranslation('errors');
  const {revalidate} = useRevalidator();

  // Resolves to nothing when a newer choice took over.
  return async (formData: FormData): Promise<boolean | undefined> => {
    // The last choice wins: an older request must not set its cookie after it.
    latestSaves.get(action)?.abort();
    const save = new AbortController();
    latestSaves.set(action, save);
    setPending?.(true);

    const [error, response] = await tryCatch(fetch, action, {
      body: formData,
      method: 'POST',
      redirect: 'manual',
      signal: save.signal,
    });
    const isStored = !error && isSaved(response);

    if (latestSaves.get(action) !== save) return;

    if (isStored) await revalidate();
    else notify.error(t('saveFailed'));

    if (latestSaves.get(action) === save) setPending?.(false);

    return isStored;
  };
};
