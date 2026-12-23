/**
 * Following a commented element from one version of a page to the next.
 *
 * `relocateElement` keeps a comment when its element has an id, or sits at the
 * same path with the same words. A page an agent rewrote usually has neither: a
 * section added at the top moves every path below it, and most elements have no
 * id. So the two versions are laid side by side, the way a diff does, and the
 * element is followed from the old one to the new one.
 *
 * What it still refuses to do is guess. An element whose words are gone, with
 * nothing alike where it used to be, stays lost. Short texts (a number in a
 * table cell, a button) are too common to follow by themselves, so what holds
 * them has to have been followed to the same place, or the text has to be the
 * only one of its kind in both versions.
 */

import { createHash } from 'node:crypto';
import { MIN_SNIPPET_LENGTH } from './anchors.js';
import {
  ELEMENT_TEXT_CAP,
  elementsOf,
  proofFor,
  type ElementAnchor,
  type ElementRelocation,
  type SourceElement,
} from './html-source.js';

/** Never something a reader points at. */
const SKIPPED = new Set(['html', 'head', 'body', 'title', 'meta', 'link', 'base', 'script', 'style', 'noscript', 'template']);

/** How alike two texts must be to be the same passage, reworded. */
const ALIKE = 0.5;

/** The most cells one table of the diff may have. Beyond it, only exact and unique matches count. */
const DIFF_CELLS = 4_000_000;

/** The most text compared when judging whether a passage was reworded. */
const COMPARED = 800;

interface Block {
  element: SourceElement;
  /** What it says: its words, or its label, or nothing. */
  words: string;
  /** Equal for two blocks that say exactly the same thing. */
  key: string;
}

export interface CarryOver {
  follow: (anchor: ElementAnchor) => ElementRelocation;
}

function blocksOf(html: string): Block[] {
  const blocks: Block[] = [];
  for (const element of elementsOf(html)) {
    if (element.start === null || SKIPPED.has(element.tag)) continue;
    const words = element.text || element.label || '';
    // A picture is its label and its bytes; anything without words is its markup.
    const own = element.text ? '' : html.slice(element.start, element.end ?? element.start);
    blocks.push({ element, words, key: createHash('sha1').update(`${element.tag}\0${words}\0${own}`).digest('base64') });
  }
  return blocks;
}

/** Works out, once, how one version of a page became the next. */
export function carryOver(oldHtml: string, newHtml: string): CarryOver {
  const before = blocksOf(oldHtml);
  const after = blocksOf(newHtml);
  const exact = align(before, after);

  const taken = new Set<number>();
  for (const to of exact) if (to >= 0) taken.add(to);

  const byPath = new Map(before.map((block, index) => [block.element.path, index]));
  const afterByPath = new Map(after.map((block, index) => [block.element.path, index]));
  const reworded = new Map<number, number>();
  const settledGaps = new Set<number>();

  /** Pairs up what is left between two matched neighbours, most alike first. */
  function settleGap(index: number): void {
    let from = index;
    while (from > 0 && exact[from - 1]! < 0) from -= 1;
    if (settledGaps.has(from)) return;
    settledGaps.add(from);
    let to = index;
    while (to < before.length && exact[to]! < 0) to += 1;

    const low = from === 0 ? 0 : exact[from - 1]! + 1;
    const high = to === before.length ? after.length : exact[to]!;
    if ((to - from) * (high - low) > 40_000) return;

    const pairs: { score: number; drift: number; i: number; j: number }[] = [];
    for (let i = from; i < to; i += 1) {
      for (let j = low; j < high; j += 1) {
        const a = before[i]!;
        const b = after[j]!;
        if (taken.has(j) || a.element.tag !== b.element.tag) continue;
        const score = a.words === '' && b.words === '' ? soleOfItsKind(i, j) : likeness(a.words, b.words);
        if (score >= ALIKE) pairs.push({ score, drift: Math.abs(i - from - (j - low)), i, j });
      }
    }
    pairs.sort((a, b) => b.score - a.score || a.drift - b.drift);
    for (const { i, j } of pairs) {
      if (reworded.has(i) || taken.has(j)) continue;
      reworded.set(i, j);
      taken.add(j);
    }

    /** Two things without a word between them are the same thing only when there is one on each side. */
    function soleOfItsKind(i: number, j: number): number {
      const wordless = (block: Block, tag: string) => block.words === '' && block.element.tag === tag;
      const tag = before[i]!.element.tag;
      const olds = before.slice(from, to).filter((block) => wordless(block, tag)).length;
      const news = after.slice(low, high).filter((block, at) => wordless(block, tag) && (low + at === j || !taken.has(low + at))).length;
      return olds === 1 && news === 1 ? 1 : 0;
    }
  }

  function placeOf(index: number): number {
    if (exact[index]! >= 0) return exact[index]!;
    settleGap(index);
    return reworded.get(index) ?? -1;
  }

  const holderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

  /** Whether what holds the old element was followed to what holds the new one. */
  function sameHolder(oldPath: string, newPath: string): boolean {
    const oldHolder = byPath.get(holderOf(oldPath));
    const newHolder = afterByPath.get(holderOf(newPath));
    // Straight in the body, or in something the parser made up (a tbody).
    if (oldHolder === undefined || newHolder === undefined) {
      if (oldHolder !== undefined || newHolder !== undefined) return false;
      const up = holderOf(oldPath);
      const across = holderOf(newPath);
      return up === '' || across === '' || (!up.includes('/') && !across.includes('/')) || sameHolder(up, across);
    }
    return placeOf(oldHolder) === newHolder;
  }

  function onlyOne(key: string): boolean {
    return before.filter((block) => block.key === key).length === 1 && after.filter((block) => block.key === key).length === 1;
  }

  return {
    follow(anchor) {
      const index = byPath.get(anchor.path);
      // The path is from the version this thread was last found in. Something
      // else at it means that was not the version before this one.
      if (index === undefined || before[index]!.element.tag !== anchor.tag) return byWords(after, newHtml, anchor);
      const from = before[index]!;
      if (!stillSays(from, oldHtml, anchor)) return byWords(after, newHtml, anchor);

      const to = placeOf(index);
      if (to < 0) return { found: false };
      const found = after[to]!;
      if (
        from.words.length < MIN_SNIPPET_LENGTH &&
        !sameHolder(from.element.path, found.element.path) &&
        !(from.key === found.key && onlyOne(from.key))
      ) {
        return { found: false };
      }
      return { found: true, drifted: from.key !== found.key, anchor: moved(anchor, found, newHtml) };
    },
  };
}

function stillSays(block: Block, html: string, anchor: ElementAnchor): boolean {
  if (block.element.text.slice(0, ELEMENT_TEXT_CAP) === anchor.text) return true;
  return proofFor(html, block.element.path) === anchor.text;
}

function moved(anchor: ElementAnchor, to: Block, html: string): ElementAnchor {
  return {
    ...anchor,
    path: to.element.path,
    tag: to.element.tag,
    // An anchor with an id is proved by its plain words, one without by proofFor.
    text: anchor.elementId === null ? proofFor(html, to.element.path) : to.element.text.slice(0, ELEMENT_TEXT_CAP),
  };
}

/** Lost some versions ago: its words coming back, once, bring it back. */
function byWords(after: Block[], html: string, anchor: ElementAnchor): ElementRelocation {
  if (anchor.text.length < MIN_SNIPPET_LENGTH) return { found: false };
  const same = after.filter(
    (block) =>
      block.element.tag === anchor.tag &&
      block.element.text.length >= MIN_SNIPPET_LENGTH &&
      block.element.text.slice(0, ELEMENT_TEXT_CAP) === anchor.text,
  );
  return same.length === 1 ? { found: true, drifted: false, anchor: moved(anchor, same[0]!, html) } : { found: false };
}

// ---------------------------------------------------------------------------
// Laying the two side by side
// ---------------------------------------------------------------------------

/**
 * Where each old block is in the new page, or -1. Only blocks that say exactly
 * the same thing, in the same order.
 *
 * Blocks found once on each side are pinned first (the patience diff), and the
 * stretches between pins are compared in full.
 */
function align(before: Block[], after: Block[]): Int32Array {
  const match = new Int32Array(before.length).fill(-1);
  let previousOld = 0;
  let previousNew = 0;
  for (const [i, j] of [...pinsOf(before, after), [before.length, after.length] as const]) {
    fill(before, after, match, previousOld, i, previousNew, j);
    if (i < before.length) match[i] = j;
    previousOld = i + 1;
    previousNew = j + 1;
  }
  return match;
}

function pinsOf(before: Block[], after: Block[]): [number, number][] {
  const once = (blocks: Block[]) => {
    const at = new Map<string, number>();
    blocks.forEach((block, index) => at.set(block.key, at.has(block.key) ? -1 : index));
    return at;
  };
  const olds = once(before);
  const news = once(after);
  const pairs: [number, number][] = [];
  for (const [key, i] of olds) {
    const j = news.get(key);
    if (i >= 0 && j !== undefined && j >= 0) pairs.push([i, j]);
  }
  pairs.sort((a, b) => a[0] - b[0]);

  // The longest run of pairs in order on both sides.
  const tails: number[] = [];
  const back = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, j], at) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]!]![1] < j) low = middle + 1;
      else high = middle;
    }
    if (low > 0) back[at] = tails[low - 1]!;
    tails[low] = at;
  });
  const run: [number, number][] = [];
  for (let at = tails.at(-1) ?? -1; at >= 0; at = back[at]!) run.unshift(pairs[at]!);
  return run;
}

function fill(before: Block[], after: Block[], match: Int32Array, i0: number, i1: number, j0: number, j1: number): void {
  while (i0 < i1 && j0 < j1 && before[i0]!.key === after[j0]!.key) match[i0++] = j0++;
  while (i0 < i1 && j0 < j1 && before[i1 - 1]!.key === after[j1 - 1]!.key) match[--i1] = --j1;
  const rows = i1 - i0;
  const columns = j1 - j0;
  if (rows === 0 || columns === 0 || (rows + 1) * (columns + 1) > DIFF_CELLS) return;

  const width = columns + 1;
  const length = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      length[i * width + j] =
        before[i0 + i]!.key === after[j0 + j]!.key
          ? length[(i + 1) * width + j + 1]! + 1
          : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!);
    }
  }
  for (let i = 0, j = 0; i < rows && j < columns; ) {
    if (before[i0 + i]!.key === after[j0 + j]!.key) match[i0 + i++] = j0 + j++;
    else if (length[(i + 1) * width + j]! >= length[i * width + j + 1]!) i += 1;
    else j += 1;
  }
}

/** How much two texts share, from 0 to 1, by pairs of characters. Works for text without spaces too. */
export function likeness(a: string, b: string): number {
  const x = a.slice(0, COMPARED).toLowerCase();
  const y = b.slice(0, COMPARED).toLowerCase();
  if (x === y) return x === '' ? 0 : 1;
  if (x.length < 2 || y.length < 2) return 0;
  const pairs = new Map<string, number>();
  for (let at = 0; at < x.length - 1; at += 1) {
    const pair = x.slice(at, at + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let shared = 0;
  for (let at = 0; at < y.length - 1; at += 1) {
    const pair = y.slice(at, at + 2);
    const left = pairs.get(pair) ?? 0;
    if (left > 0) {
      shared += 1;
      pairs.set(pair, left - 1);
    }
  }
  return (2 * shared) / (x.length + y.length - 2);
}
