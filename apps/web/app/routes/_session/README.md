# `_session`: Auth-Guarded Route Group Hook Point

Hook point for authenticated pages. Empty by design; the template is not prescriptive about auth.

## When you add auth

1. Pick your auth provider (Supabase, Clerk, Auth0, Firebase, custom, etc.)
2. Create `app/routes/_session.tsx` as the guarded pathless layout, with a loader that enforces authentication:

   ```tsx
   import {Outlet, redirect} from 'react-router';
   import RouteError from '~/components/errors/route-error';
   import type {Route} from './+types/_session';

   export const loader = async ({request}: Route.LoaderArgs) => {
     const user = await yourAuthProvider.getUser(request);
     if (!user) throw redirect('/login');
     return {user};
   };

   const SessionLayout = () => <Outlet />;
   export default SessionLayout;

   // The error page of every page below, inside the layout.
   export const ErrorBoundary = RouteError;
   ```

3. Add child routes as `app/routes/_session.<name>.tsx` (e.g. `_session.profile.tsx`, `_session.settings.tsx`). `gaia scaffold route <name> --group _session` writes those children for you. The parent loader is a navigation guard, not a data or write guard: it guards neither a child's action nor a child's loader on a single-fetch request, which can name only the child route. Each write action guards itself, and a protected read is guarded in its own loader or in middleware.

## Why this file is not a route

This folder holds no `route.*` or `index.*` module, so `@react-router/fs-routes` skips it entirely. Do not add route modules inside this folder; routes are flat files that live beside it, directly under `app/routes/`.
