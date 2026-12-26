/** A promise a test settles by hand, so it can order two calls that run at once. */
export const deferred = (): PromiseWithResolvers<undefined> =>
  // eslint-disable-next-line canonical/no-use-extend-native -- a false positive: the rule's list of native methods predates `Promise.withResolvers`
  Promise.withResolvers<undefined>();
