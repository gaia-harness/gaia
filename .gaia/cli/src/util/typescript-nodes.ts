/** Lookups on TypeScript syntax nodes. The compiler is the caller's: the CLI bundle never carries one. */
import type {BindingName, Statement, SyntaxKind} from 'typescript';
import type {Ts} from './load-typescript.js';

/** Every name a declaration or parameter binds, through any nesting of patterns. */
export const boundNames = (ts: Ts, name: BindingName): string[] =>
  ts.isIdentifier(name) ?
    [name.text]
  : name.elements.flatMap((element) =>
      ts.isBindingElement(element) ? boundNames(ts, element.name) : []
    );

export const hasModifier = (
  ts: Ts,
  node: Statement,
  kind: SyntaxKind
): boolean =>
  (ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined)?.some(
    (modifier) => modifier.kind === kind
  ) ?? false;
