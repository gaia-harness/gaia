/** The page on which a person marks real rewordings without opening a file. */
import {groupBy} from './group-by.js';
import type {SettledWording} from './settle.js';
import type {Tree} from './tree.js';
import type {WordingContext} from './types.js';
import {diffWords} from './word-diff.js';
import type {WordPart} from './word-diff.js';
import {findOnce} from './wording.js';

export const MARKS = ['keep', 'reject', 'cannot tell'] as const;

/** A picked rewording, with its place in the text and its explanation. */
export type Finding = {
  after: string;
  before: string;
  context: WordingContext;
  row: SettledWording;
};

export type Mark = (typeof MARKS)[number];

const LINES_AROUND = 6;

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** The lines just before and just after a passage, as the file has them. */
export const linesAround = (
  tree: Tree,
  {old, path}: Pick<SettledWording, 'old' | 'path'>
): {after: string; before: string} => {
  const {span} = findOnce(tree, path, old);
  const lines = tree.lines(path) ?? [];

  if (span === undefined) return {after: '', before: ''};

  return {
    after: lines.slice(span.end, span.end + LINES_AROUND).join('\n'),
    before: lines
      .slice(Math.max(0, span.start - 1 - LINES_AROUND), span.start - 1)
      .join('\n'),
  };
};

/** The next ones to show, spread over the kinds first and the files next. */
export const pickSpread = (
  pool: readonly SettledWording[],
  picked: readonly SettledWording[],
  count: number
): SettledWording[] => {
  const left = [...pool];
  const held = [...picked];

  while (held.length < picked.length + count) {
    const byKind = groupBy(held, ({kind}) => kind);
    const byPath = groupBy(held, ({path}) => path);
    const crowding = ({kind, path}: SettledWording): [number, number] => [
      byKind.get(kind)?.length ?? 0,
      byPath.get(path)?.length ?? 0,
    ];
    const [next] = left.toSorted((a, b) => {
      const [kindA, pathA] = crowding(a);
      const [kindB, pathB] = crowding(b);

      return kindA - kindB || pathA - pathB;
    });

    if (next === undefined) break;

    held.push(next);
    left.splice(left.indexOf(next), 1);
  }

  return held.slice(picked.length);
};

const marked = (parts: readonly WordPart[]): string =>
  parts
    .map(({isChanged, text}) =>
      isChanged ? `<mark>${escapeHtml(text)}</mark>` : escapeHtml(text)
    )
    .join('');

const section = ({after, before, context, row}: Finding, index: number) => {
  const diff = diffWords(row.old, row.new);
  const id = escapeHtml(row.id);
  const facts = row.check.facts
    .map(
      ({fact, kept_by: keptBy}) =>
        `<li>${escapeHtml(fact)}<br><small>Kept by: ${escapeHtml(keptBy)}</small></li>`
    )
    .join('');
  const choices = MARKS.map(
    (mark) =>
      `<label><input type="radio" name="${id}" value="${mark}"> ${mark}</label>`
  ).join('');

  return `<section data-id="${id}">
<h2>${index + 1}. ${escapeHtml(row.path)}</h2>
<p>${escapeHtml(context.file_is)}</p>
<p><b>What the passage is for:</b> ${escapeHtml(context.passage_for)}</p>
<h3>Old, in its place</h3>
<pre><span>${escapeHtml(before)}</span>
${marked(diff.old)}
<span>${escapeHtml(after)}</span></pre>
<h3>New</h3>
<pre>${marked(diff.new)}</pre>
<p><b>Kind of change:</b> ${escapeHtml(context.kind_means)}</p>
<p><b>What it aims to do better for Claude:</b> ${escapeHtml(context.why_for_claude)}</p>
<p><b>The facts in the old wording:</b></p>
<ul>${facts}</ul>
<p><b>What could be lost:</b> ${escapeHtml(row.check.loss)}</p>
<fieldset><legend>Your answer</legend>${choices}</fieldset>
</section>`;
};

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:0 auto;padding:1rem;color:#1a1a1a;background:#fff}
section{border-top:2px solid #999;margin-top:2rem}
h2{font-size:1.1rem;overflow-wrap:anywhere}
h3{font-size:1rem;margin-bottom:.25rem}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f4f4;padding:.75rem}
pre span{color:#666}
mark{background:#ffe08a;color:#1a1a1a}
label{display:inline-block;padding:.5rem 1rem .5rem 0}
textarea{width:100%;height:10rem}
button{font:inherit;padding:.5rem 1rem}
@media (prefers-color-scheme:dark){body{color:#eee;background:#161616}pre{background:#262626}pre span{color:#aaa}mark{background:#6b5200;color:#fff}}`;

// The text box is always there, because a browser can refuse the clipboard.
// The first copied line names the check, since ids repeat from one check to the next.
const SCRIPT = String.raw`const box=document.querySelector('textarea');
const count=document.querySelector('output');
const total=document.querySelectorAll('section[data-id]').length;
const update=()=>{const picked=[...document.querySelectorAll('input:checked')];
box.value=[box.dataset.check,...picked.map((input)=>input.name+' '+input.value)].join('\n');
count.textContent=picked.length+' of '+total+' answered';};
document.addEventListener('change',update);
document.querySelector('button').addEventListener('click',()=>{box.select();navigator.clipboard?.writeText(box.value);});
update();`;

export const buildPage = (
  findings: readonly Finding[],
  checkLine: string
): string => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Rewordings to mark</title>
<style>${STYLE}</style>
<h1>Rewordings to mark</h1>
<p>Each one changes text that instructs Claude. Judge the wording only: every fact was checked already, and is listed. Changed words are highlighted.</p>
<p>Choose <b>keep</b> when you would want the new wording, <b>reject</b> when you would not, and <b>cannot tell</b> when this page does not give you enough to decide. Cannot tell counts neither way: another finding takes its place.</p>
<p>There is no recommendation, on purpose: your taste is what is being tested here, and advice would bias the only test of it.</p>
${findings.map((finding, index) => section(finding, index)).join('\n')}
<section>
<h2>Your answers</h2>
<p><output></output></p>
<textarea readonly data-check="${escapeHtml(checkLine)}"></textarea>
<p><button type="button">Copy the answers</button></p>
</section>
<script>${SCRIPT}</script>
</html>
`;
