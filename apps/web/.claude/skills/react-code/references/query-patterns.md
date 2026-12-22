# TanStack Query Patterns

- Check `data` before `isError`: a failed refresh keeps the data already on screen.
- An edit field over query data keeps only the user's draft in state: `value = draft ?? data.title`.

When the user can change several rows before the first save settles:

- Call `useMutation` once per row with `scope: {id: rowId}`, so two changes to one row save in order.
- Give every row's mutation the same `mutationKey`, and in `onSettled` invalidate only when `queryClient.isMutating({mutationKey}) === 1`.
- When a save fails, undo that row only. Never restore a snapshot of the whole list.
