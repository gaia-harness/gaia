/** Blocks the process for `milliseconds`, for a synchronous section that polls. */
export const sleepSync = (milliseconds: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
};
