/** A promise a test settles by hand, so it can order two calls that run at once. */

type Deferred = {promise: Promise<undefined>; settle: () => void};

export const deferred = (): Deferred => {
  const resolvers: ((value: undefined) => void)[] = [];
  const promise = new Promise<undefined>((resolve) => {
    resolvers.push(resolve);
  });

  return {
    promise,
    settle: () => {
      resolvers[0]?.(undefined);
    },
  };
};
