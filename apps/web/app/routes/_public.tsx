import {Outlet} from 'react-router';
import RouteError from '~/components/errors/route-error';
import Layout from '~/components/layout';

// This is where routes that are publicly available go
const PublicRoute = () => (
  <Layout>
    <Outlet />
  </Layout>
);

export default PublicRoute;

export const ErrorBoundary = RouteError;
