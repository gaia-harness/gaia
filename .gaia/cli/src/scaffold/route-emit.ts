import path from 'node:path';
import {writeAndRecordWith} from './fs.js';
import {buildDataPageVars, skeletonMarkup} from './route-data-page.js';
import {buildDataStoryVars} from './route-data-story.js';
import {
  buildDataLocaleVars,
  buildDataRouteVars,
  buildFallbackVars,
  buildLoaderDataVars,
  hasFallback,
  resolveDataRouteNames,
} from './route-data.js';
import type {DataRouteContext, DataRouteNames} from './route-data.js';
import type {ParsedFlags} from './route-flags.js';
import {writeLocaleFiles} from './route-locale.js';
import {renderTemplate, templatePath} from './template.js';
import type {TemplateVars} from './template.js';
import type {ScaffoldResult} from './types.js';

/** Absolute path of a template under `templates/route/`. */
const routeTemplate = (fileName: string): string =>
  templatePath(path.join('route', fileName));

export type ResolvedNames = Pick<
  DataRouteNames,
  'i18nKey' | 'pageName' | 'routeFile' | 'routeName'
>;

// The legacy route names are the list route's: page folder, component, and the
// route's import use the `<Pascal>Page` convention (e.g. `IndexPage`), and the
// route component stays `<Pascal>Route`.
export const resolveNames = (
  kebabName: string,
  group: string
): ResolvedNames => {
  const {i18nKey, pageName, routeFile, routeName} = resolveDataRouteNames(
    kebabName,
    group,
    'list'
  );

  return {i18nKey, pageName, routeFile, routeName};
};

type BuildRouteVarsArgs = {
  flags: ParsedFlags;
  name: string;
  names: ResolvedNames;
};

const buildRouteVars = (args: BuildRouteVarsArgs): TemplateVars => {
  const {flags, name, names} = args;
  // Only --i18n writes the `pages` locale keys, so a loader that looks them up
  // without it fails typecheck against the typed i18next resources. The
  // literal loader takes no args, so it needs no `Route` type either.
  const hasLoaderI18n = flags.loader && flags.i18n;

  return {
    hasAction: flags.action,
    hasLoader: flags.loader,
    hasLoaderI18n,
    hasLoaderNoI18n: flags.loader && !flags.i18n,
    i18nKey: names.i18nKey,
    needsRouteType: hasLoaderI18n || flags.action,
    pageName: names.pageName,
    routeFile: names.routeFile,
    routeName: names.routeName,
    routeSlug: name,
  };
};

type TemplateWrite = {
  absPath: string;
  template: string;
  vars: TemplateVars;
};

/** Renders each template and writes it, in order, recording the results. */
const writeTemplates = (
  writes: readonly TemplateWrite[],
  dryRun: boolean,
  result: ScaffoldResult
): void => {
  for (const {absPath, template, vars} of writes) {
    writeAndRecordWith({
      absPath,
      contents: renderTemplate(routeTemplate(template), vars),
      dryRun,
      result,
    });
  }
};

type EmitRouteFilesArgs = {
  flags: ParsedFlags;
  name: string;
  names: ResolvedNames;
  result: ScaffoldResult;
  root: string;
};

/** Write the route, page, and optional locale files; a string is the failure message. */
export const emitRouteFiles = (args: EmitRouteFilesArgs): null | string => {
  const {flags, name, names, result, root} = args;
  const {dryRun, i18n, loader} = flags;
  const {i18nKey, pageName, routeFile, routeName} = names;
  const pageDir = path.join(root, 'app', 'pages', name);
  const pageVars: TemplateVars = {
    hasI18n: i18n,
    hasImports: i18n || loader,
    hasLoader: loader,
    headingText: i18n ? "{t('title')}" : pageName,
    i18nKey,
    noLoader: !loader,
    pageName,
    routeName,
    routeSlug: name,
  };

  writeTemplates(
    [
      {
        absPath: path.join(root, 'app', 'routes', `${routeFile}.tsx`),
        template: 'route.tsx.tmpl',
        vars: buildRouteVars({flags, name, names}),
      },
      {
        absPath: path.join(pageDir, 'page.tsx'),
        template: 'page.index.tsx.tmpl',
        vars: pageVars,
      },
      {
        absPath: path.join(pageDir, 'tests', 'page.stories.tsx'),
        template: 'page.stories.tsx.tmpl',
        vars: pageVars,
      },
      ...(loader ?
        [
          {
            absPath: path.join(pageDir, 'types.ts'),
            template: 'types.loader.ts.tmpl',
            vars: {},
          },
        ]
      : []),
    ],
    dryRun,
    result
  );

  if (!i18n) return null;

  return writeLocaleFiles({
    contents: renderTemplate(routeTemplate('locale.ts.tmpl'), {
      i18nKey,
      pageName,
      routeName: name,
    }),
    dryRun,
    importName: i18nKey,
    moduleName: name,
    result,
    root,
  });
};

type EmitDataRouteFilesArgs = {
  context: DataRouteContext;
  dryRun: boolean;
  result: ScaffoldResult;
  root: string;
};

/** Write a data route's files; a string is the failure message. */
export const emitDataRouteFiles = (
  args: EmitDataRouteFilesArgs
): null | string => {
  const {context, dryRun, result, root} = args;
  const {data, i18n} = context.flags;
  const {names} = context;
  const pageDir = path.join(root, 'app', 'pages', ...names.pagePath.split('/'));

  const fallbackDir = path.join(pageDir, 'hydrate-fallback');

  writeTemplates(
    [
      {
        absPath: path.join(root, 'app', 'routes', `${names.routeFile}.tsx`),
        template: `route.${data}.tsx.tmpl`,
        vars: buildDataRouteVars(context),
      },
      {
        absPath: path.join(pageDir, 'page.tsx'),
        template: 'page.data.tsx.tmpl',
        vars: buildDataPageVars(context),
      },
      ...(data === 'query' ?
        []
      : [
          {
            absPath: path.join(pageDir, 'types.ts'),
            template: 'types.data.ts.tmpl',
            vars: buildLoaderDataVars(context),
          },
        ]),
      ...(hasFallback(context) ?
        [
          {
            absPath: path.join(fallbackDir, 'index.tsx'),
            template: 'hydrate-fallback.tsx.tmpl',
            vars: {
              ...buildFallbackVars(context),
              skeletonMarkup: skeletonMarkup(context),
            },
          },
          {
            absPath: path.join(fallbackDir, 'tests', 'index.stories.tsx'),
            template: 'hydrate-fallback.stories.tsx.tmpl',
            vars: buildFallbackVars(context),
          },
        ]
      : []),
      {
        absPath: path.join(pageDir, 'tests', 'page.stories.tsx'),
        template: 'page.data.stories.tsx.tmpl',
        vars: buildDataStoryVars(context),
      },
    ],
    dryRun,
    result
  );

  if (!i18n) return null;

  return writeLocaleFiles({
    contents: renderTemplate(
      routeTemplate('locale.data.ts.tmpl'),
      buildDataLocaleVars(context)
    ),
    dryRun,
    importName: names.i18nKey,
    moduleName: names.localeModule,
    result,
    root,
  });
};
