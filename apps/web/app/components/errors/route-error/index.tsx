/* eslint-disable no-console -- the boundary logs the error it renders */
import {useTranslation} from 'react-i18next';
import {isRouteErrorResponse, useRevalidator} from 'react-router';
import ErrorStack from '~/components/errors/error-stack';
import Layout from '~/components/layout';
import {Button} from '~/components/ui/button';
import {canUseDOM} from '~/utils/dom';

type RouteErrorProps = {
  error: unknown;
};

/** What a layout route exports as its `ErrorBoundary`: the error, in the layout. */
const RouteError = ({error}: RouteErrorProps) => {
  const {t} = useTranslation('errors');
  const {revalidate, state} = useRevalidator();

  if (!canUseDOM) {
    // Server-Side log of error
    console.error(error);
  }

  const isNotFound = isRouteErrorResponse(error) && error.status === 404;
  const message = t(isNotFound ? 'pageNotFound' : 'pageNotLoaded');

  const handleClickTryAgain = async () => {
    await revalidate();
  };

  return (
    <Layout>
      <title>{message}</title>
      <div className="flex h-full flex-col items-center justify-center gap-4 p-4">
        <div role="alert">
          <h1 className="text-2xl">{message}</h1>
        </div>
        {!isNotFound && (
          <Button onClick={handleClickTryAgain} type="button" variant="outline">
            {state === 'loading' ? t('loading', {ns: 'common'}) : t('tryAgain')}
          </Button>
        )}
        {process.env.NODE_ENV !== 'production' && error instanceof Error && (
          <ErrorStack
            className="max-h-128 max-w-full overflow-y-auto"
            stack={error.stack}
          />
        )}
      </div>
    </Layout>
  );
};

export default RouteError;
