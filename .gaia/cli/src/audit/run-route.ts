/** The routes a run can be asked for, and which one a run's flag takes. */
import {recordRoutes} from './state.js';
import type {RunRoute} from './tier.js';

/** Every record route a run can be asked for: no run asks for light or none. */
export const runRoutes = recordRoutes.filter(
  (route): route is RunRoute => route !== 'light' && route !== 'none'
);

/** The route a run asked with `isSpecialist` takes, which decides what its tier may narrow from. */
export const runRoute = ({isSpecialist}: {isSpecialist: boolean}): RunRoute =>
  isSpecialist ? 'specialist' : 'default';
