import {startTransition, useEffect} from 'react';
import type {Location} from 'react-router';
import {useTranslation} from 'react-i18next';
import {useLocation, useNavigation, useRevalidator} from 'react-router';
import {tryCatch} from '~/utils/function';
import {notify} from '~/utils/notify';

type SavePreferenceOptions = {
  action: string;
  isSaved?: (response: Response) => boolean;
  /** Loads the page's data after a stored save, in place of a revalidation. */
  reload?: () => Promise<void> | void;
  /** Told when a save starts and when the latest one ends. */
  setPending?: (isPending: boolean) => void;
};

const isOk = (response: Response): boolean => response.ok;

type Save = {controller: AbortController; isStored: Promise<boolean>};

// Per action, so every control that saves one preference shares one order.
const latestSaves = new Map<string, Save>();
const latestReloads = new Map<string, Promise<void> | void>();

// A new id per failure: a reused one can keep the closed toast's element.
let failureCount = 0;
let failureToastId: string | undefined;

let isSubmissionPending = false;

let pendingPage: Location | undefined;
let scrollToKeep: undefined | {top: number; url: string};

// Not inline in the effect: the React Compiler reads a module variable again at
// each use, so a copy taken there reads as already cleared.
const takeScrollToKeep = () => {
  const kept = scrollToKeep;
  scrollToKeep = undefined;

  return kept;
};

/**
 * Call from a component that stays mounted across pages: a save can end after
 * its control has unmounted, when only this knows what the router is doing.
 */
export const useTrackSubmission = (): void => {
  const {formMethod, location: nextLocation, state} = useNavigation();
  const location = useLocation();

  useEffect(() => {
    const isGet = !formMethod || formMethod === 'GET';
    pendingPage = state === 'loading' && isGet ? nextLocation : undefined;

    return () => {
      pendingPage = undefined;
    };
  }, [formMethod, nextLocation, state]);

  // The router scrolls to a `#hash` target even under `preventScrollReset`. It
  // does so in a layout effect, so this passive effect runs after it.
  useEffect(() => {
    const kept = takeScrollToKeep();

    if (
      kept?.url === `${location.pathname}${location.search}${location.hash}`
    ) {
      window.scrollTo(0, kept.top);
    }
  }, [location]);

  useEffect(() => {
    // Still pending while the page loads after the action: its redirect or
    // result has not rendered yet.
    isSubmissionPending =
      state !== 'idle' && !!formMethod && formMethod !== 'GET';

    return () => {
      isSubmissionPending = false;
    };
  }, [formMethod, state]);
};

/** A navigation started now would abort this submission. */
export const hasPendingSubmission = (): boolean => isSubmissionPending;

/** The page a GET navigation is loading, with the router's `basename`. */
export const getPendingPage = (): Location | undefined => pendingPage;

/** Restores the current scroll position once the router has rendered `url`. */
export const keepScroll = (url: string): void => {
  scrollToKeep = {top: window.scrollY, url};
};

// A plain `fetch`, not a React Router submission: the router replaces the page
// with the error boundary when an action fails, and reloads it when the route's
// module cannot be loaded, as happens offline.
export const useSavePreference = ({
  action,
  isSaved = isOk,
  reload,
  setPending,
}: SavePreferenceOptions) => {
  const {t} = useTranslation('errors');
  const {revalidate} = useRevalidator();

  // Resolves to the outcome of the latest save, so a control whose own save was
  // superseded still learns whether a choice was stored.
  return async (formData: FormData): Promise<boolean> => {
    // The last choice wins: an older request must not set its cookie after it.
    latestSaves.get(action)?.controller.abort();
    // The earlier failure's message is out of date once another save starts.
    if (failureToastId !== undefined) notify.dismiss(failureToastId);

    const controller = new AbortController();
    const isLatest = () => latestSaves.get(action)?.controller === controller;

    const send = async (): Promise<boolean> => {
      const [error, response] = await tryCatch(fetch, action, {
        body: formData,
        method: 'POST',
        redirect: 'manual',
        signal: controller.signal,
      });
      const newer = latestSaves.get(action);

      if (newer && newer.controller !== controller) return newer.isStored;

      return !error && isSaved(response);
    };
    const save = {controller, isStored: send()};
    latestSaves.set(action, save);
    setPending?.(true);

    const isStored = await save.isStored;

    if (!isLatest()) return isStored;

    if (isStored) latestReloads.set(action, (reload ?? revalidate)());
    else {
      // Overlapping saves of two preferences can both fail; a message left
      // untracked here would never be closed by a later save.
      if (failureToastId !== undefined) notify.dismiss(failureToastId);
      failureCount += 1;
      failureToastId = notify.error(
        t('saveFailed'),
        `save-failed-${failureCount}`
      );
    }

    // A failed save waits too: an earlier stored choice may still be loading.
    await latestReloads.get(action);

    // A transition, so this commits together with the revalidated data.
    if (isLatest()) startTransition(() => setPending?.(false));

    return isStored;
  };
};
