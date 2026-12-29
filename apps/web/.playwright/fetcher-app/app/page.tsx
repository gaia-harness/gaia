import {useFetcher} from 'react-router';
import PrepareFetcher from '~/components/prepare-fetcher';

const Page = () => {
  const fetcher = useFetcher();

  return (
    <main>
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
