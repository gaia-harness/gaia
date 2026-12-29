import {Link} from 'react-router';
import {useHydrated} from 'remix-utils/use-hydrated';

// No link before hydration, so a click on it navigates inside the app.
const Start = () => {
  const isHydrated = useHydrated();

  return isHydrated && <Link to="/page">Page</Link>;
};

export default Start;
