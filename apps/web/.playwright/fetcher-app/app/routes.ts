import type {RouteConfig} from '@react-router/dev/routes';
import {index, route} from '@react-router/dev/routes';

export default [
  index('start.tsx'),
  route('page', 'page.tsx'),
  route('save', 'save.ts'),
  route('search', 'search.ts'),
] satisfies RouteConfig;
