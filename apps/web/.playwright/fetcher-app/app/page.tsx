import {useState} from 'react';
import {useFetcher, useSearchParams} from 'react-router';
import {useHydrated} from 'remix-utils/use-hydrated';
import PrepareFetcher from '~/components/prepare-fetcher';

const Page = () => {
  const fetcher = useFetcher();
  const [searchParams] = useSearchParams();
  const isHydrated = useHydrated();
  const [item, setItem] = useState(() => searchParams.get('item'));

  return (
    <main>
      {item !== null && (
        <>
          <PrepareFetcher key={item} path={`/items/${item}`} />
          {/* Not before hydration, when a click on it would do nothing. */}
          {isHydrated && (
            <button onClick={() => setItem('2')} type="button">
              Next item
            </button>
          )}
        </>
      )}
      <PrepareFetcher path="/search" />
      <PrepareFetcher path="/save" />
      <input aria-label="Draft" />
      <button onClick={async () => fetcher.load('/search?q=a')} type="button">
        Search
      </button>
      <button
        onClick={async () =>
          fetcher.submit({}, {action: '/save', method: 'post'})
        }
        type="button"
      >
        Save
      </button>
    </main>
  );
};

export default Page;
