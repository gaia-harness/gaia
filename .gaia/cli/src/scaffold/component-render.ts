import {kebabToPascal} from './component-flags.js';
import type {PropertyEntry} from './component-flags.js';
import {renderTemplate, templatePath} from './template.js';

const TEMPLATE_FAMILY = 'component';

const buildPropsTypeBlock = (
  componentName: string,
  props: readonly PropertyEntry[]
): string => {
  if (props.length === 0) return '';
  const entries = props
    .map((property) => `  ${property.name}: ${property.type};`)
    .join('\n');

  return `type ${componentName}Props = {\n${entries}\n};\n\n`;
};

/**
 * A representative value literal for a prop, ready to splice into a JSX
 * attribute (`name={value}` or, for strings, the quoted form `name="value"`).
 * Primitives get an honest non-degenerate value so the scaffolded story
 * renders real DOM. Exotic types fall back to a typed cast the author replaces
 * (kept type-safe so the generated story still typechecks).
 */
const isFunctionType = (type: string): boolean =>
  type.includes('=>') || /\bFunction\b/u.test(type);

const buildPropertyAttribute = (property: PropertyEntry): string => {
  const {type} = property;

  if (type === 'string') return `${property.name}="${property.name}"`;
  if (type === 'number') return `${property.name}={0}`;
  if (type === 'boolean') return `${property.name}={true}`;
  if (type.endsWith('[]')) return `${property.name}={[]}`;

  // Function-typed props get a callable no-op cast: `({} as () => void)()`
  // throws TypeError the moment an author wires the prop into the render body,
  // so the fallback must be invocable, not an empty-object cast.
  if (isFunctionType(type)) {
    return `${property.name}={(() => undefined) as ${type}}`;
  }

  return `${property.name}={{} as ${type}}`;
};

const buildPropertyAttributes = (props: readonly PropertyEntry[]): string =>
  props.map(buildPropertyAttribute).join(' ');

/**
 * A story export that renders the component. With props, it renders an
 * instance carrying representative values so the play story and the
 * accessibility check have real DOM to work against; without props it renders
 * the bare component.
 */
const buildStoryExport = (
  exportName: string,
  componentName: string,
  props: readonly PropertyEntry[]
): string => {
  if (props.length === 0) {
    return `export const ${exportName} = meta.story({\n  render: () => <${componentName} />,\n});`;
  }

  const element = `<${componentName} ${buildPropertyAttributes(props)} />`;

  return `export const ${exportName} = meta.story({\n  render: () => (\n    ${element}\n  ),\n});`;
};

/**
 * The story title is the path under `app/`, each folder in PascalCase display
 * form: `app/components/price-tag` -> `Components/PriceTag`,
 * `app/pages/index/promo-banner` -> `Pages/Index/PromoBanner`. `parent` is
 * package-relative and already normalized.
 */
const buildStoryTitle = (parent: string, folder: string): string =>
  [...parent.split('/').slice(1), folder].map(kebabToPascal).join('/');

export type RenderFileOptions = {
  componentName: string;
  folder: string;
  parent: string;
  props: readonly PropertyEntry[];
};

export const renderComponentFile = (options: RenderFileOptions): string => {
  const {componentName, props} = options;
  const componentTemplate = templatePath(`${TEMPLATE_FAMILY}/index.tsx.tmpl`);
  const propsTypeBlock = buildPropsTypeBlock(componentName, props);
  const propsParam =
    props.length === 0 ?
      ''
    : `{${props.map((property) => property.name).join(', ')}}: ${componentName}Props`;

  return renderTemplate(componentTemplate, {
    Name: componentName,
    propsParam,
    propsTypeBlock,
  });
};

export const renderStoryFile = (options: RenderFileOptions): string => {
  const {componentName, folder, parent, props} = options;
  const storyTemplate = templatePath(
    `${TEMPLATE_FAMILY}/index.stories.tsx.tmpl`
  );

  return renderTemplate(storyTemplate, {
    Name: componentName,
    storyDefault: buildStoryExport('Default', componentName, props),
    storyRenders: buildStoryExport('Renders', componentName, props),
    storyTitle: buildStoryTitle(parent, folder),
  });
};
