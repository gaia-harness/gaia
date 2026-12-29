import {Links, Meta, Outlet, Scripts} from 'react-router';
import {Toaster} from '~/components/ui/toast';
import {useKeepPage} from '~/hooks/use-keep-page';
import {keepPageMiddleware} from '~/middleware/keep-page';

// eslint-disable-next-line react-refresh/only-export-components -- a route module exports it beside its component
export const clientMiddleware = [keepPageMiddleware];

// eslint-disable-next-line react-refresh/only-export-components -- a route module exports it beside its component
export const loader = () => null;

const Root = () => {
  useKeepPage();

  return (
    <html lang="en">
      <head>
        <Meta />
        <Links />
      </head>
      <body>
        <Outlet />
        <Toaster />
        <Scripts />
      </body>
    </html>
  );
};

export default Root;
