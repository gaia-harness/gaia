/** Holds the body of the audit's review to the size GitHub takes. */
import {DETAIL_CUTS} from '../residue/left-row.js';
import type {DetailCut, RowLinks} from '../residue/left-row.js';

/** The limit GitHub's own error names, in characters. */
export const BODY_LIMIT = 65_536;

/** The first of `cuts` whose text fits, less nothing where the whole does; undefined when none fits. */
export const fittedBody = <Body extends {text: string}>(
  render: (cut: DetailCut) => Body,
  cuts: readonly DetailCut[] = DETAIL_CUTS
): undefined | {body: Body; cut: DetailCut} => {
  for (const cut of cuts) {
    const body = render(cut);

    if (body.text.length <= BODY_LIMIT) return {body, cut};
  }

  return undefined;
};

const CUT_TEXT: Record<Exclude<DetailCut, 'none'>, string> = {
  declined: 'the details of the fixed and refuted findings are left out',
  fixed: 'the details of the fixed findings are left out',
  left: 'the details of the fixed and refuted findings are left out, and those of the others are shortened',
};

/** What a body over the limit says of the details it lacks. */
export const cutLines = (cut: RowLinks['cut'] = 'none'): string[] =>
  cut === 'none' ?
    []
  : [
      `To fit GitHub's size limit, ${CUT_TEXT[cut]}. The full text is in the audit's folder on the computer that ran it.`,
      '',
    ];
