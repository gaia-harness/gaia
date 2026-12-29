import type {RouteConfig} from '@react-router/dev/routes';
import {index, route} from '@react-router/dev/routes';

export default [
  index('start.tsx'),
  // A route with a param. It needs no code of its own, so it shares a module.
  route('items/:id', 'search.ts', {id: 'items'}),
  route('page', 'page.tsx'),
  route('save', 'save.ts'),
  route('search', 'search.ts'),
] satisfies RouteConfig;
