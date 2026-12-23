import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';
import { anchorForElement, elementsOf } from '../src/comments/html-source.js';
import { carryOver, likeness } from '../src/comments/carry-over.js';

/**
 * Comments on a page whose elements have no ids, after an agent rewrote it.
 *
 * The everyday case: a report gets a new section at the top, a paragraph is
 * reworded, a figure is drawn again. The comment has to follow what it is
 * about, and has to stay lost when that is gone.
 */

const figure = (bytes: string, alt = 'Accuracy over training steps') => `<figure><img src="data:image/png;base64,${bytes}" alt="${alt}"></figure>`;
const PAGE = `<!doctype html><html><head><title>Run 12</title></head><body>
<section><h2>Setup</h2><p>We train on eight GPUs for three days with the default optimizer.</p></section>
<section><h2>Results</h2><p>The new baseline improves accuracy by four points over the previous one.</p>
${figure('AAAA')}
<table><tr><th>Run</th><th>Acc</th></tr><tr><td>ours, seed 1</td><td>61.6</td></tr><tr><td>ours, seed 2</td><td>61.6</td></tr></table></section>
<section><h2>Notes</h2><p>Rerun the third seed before the deadline.</p></section>
</body></html>`;
const NEW_SECTION = '<section><h2>Summary</h2><p>Everything below was run again on Tuesday.</p></section>';

/** Comments on the one element `pick` chooses, republishes, and says where it went. */
function follow(oldHtml: string, newHtml: string, pick: (html: string) => string) {
  const built = anchorForElement(oldHtml, { path: pick(oldHtml) });
  if (!built.ok) throw new Error(built.reason);
  const outcome = carryOver(oldHtml, newHtml).follow(built.anchor);
  if (!outcome.found) return { found: false as const };
  const element = elementsOf(newHtml).find((one) => one.path === outcome.anchor.path)!;
  const row = elementsOf(newHtml).find((one) => one.path === outcome.anchor.path.slice(0, outcome.anchor.path.lastIndexOf('/')))?.text;
  return { found: true as const, row, drifted: outcome.drifted, tag: element.tag, text: element.text, source: newHtml.slice(element.start!, element.end!) };
}
const at = (tag: string, words: string, nth = 0) => (html: string) =>
  elementsOf(html).filter((one) => one.tag === tag && (one.text || one.label || '').includes(words))[nth]!.path;

const PARAGRAPH = at('p', 'improves accuracy');

describe('following an element without an id', () => {
  it('past a section added above it', () => {
    const next = PAGE.replace('<body>', `<body>${NEW_SECTION}`);
    expect(follow(PAGE, next, PARAGRAPH)).toMatchObject({ found: true, drifted: false, text: expect.stringContaining('improves accuracy') });
  });

  it('through a rewording, and says the words changed', () => {
    const next = PAGE.replace('The new baseline improves accuracy by four points over the previous one.', 'Our baseline improves accuracy by 4.1 points over the previous one.');
    expect(follow(PAGE, next, PARAGRAPH)).toMatchObject({ found: true, drifted: true, text: expect.stringContaining('4.1 points') });
  });

  it('through both at once, with the figure redrawn', () => {
    const next = PAGE.replace('<body>', `<body>${NEW_SECTION}`).replace('AAAA', 'BBBB').replace('by four points', 'by 4.1 points');
    expect(follow(PAGE, next, PARAGRAPH)).toMatchObject({ found: true, drifted: true, text: expect.stringContaining('4.1 points') });
    expect(follow(PAGE, next, at('img', 'Accuracy'))).toMatchObject({ found: true, drifted: true, source: expect.stringContaining('BBBB') });
  });

  it('to the right cell of a table that grew, where two cells hold the same number', () => {
    const next = PAGE.replace('<tr><td>ours, seed 1', '<tr><td>baseline</td><td>57.2</td></tr><tr><td>ours, seed 1');
    expect(follow(PAGE, next, at('td', '61.6', 0))).toMatchObject({ found: true, drifted: false, row: expect.stringContaining('seed 1') });
    expect(follow(PAGE, next, at('td', '61.6', 1))).toMatchObject({ found: true, drifted: false, row: expect.stringContaining('seed 2') });
  });

  it('works for text without spaces', () => {
    const page = (words: string, above = '') => `<html><body>${above}<p>前言。</p><p>${words}</p><p>结尾的一段说明文字。</p></body></html>`;
    expect(follow(page('小样本时留一法的影响需要一个数值例子来说明。'), page('小样本时，留一法的影响用一个数值例子来说明。', '<h2>新增</h2><p>新的一节。</p>'), at('p', '留一法'))).toMatchObject({ found: true, drifted: true });
  });
});

describe('what stays lost', () => {
  it('a paragraph that was deleted', () => {
    const next = PAGE.replace(/<p>The new baseline.*?<\/p>/, '');
    expect(follow(PAGE, next, PARAGRAPH)).toEqual({ found: false });
  });

  it('a paragraph replaced by one about something else', () => {
    const next = PAGE.replace('The new baseline improves accuracy by four points over the previous one.', 'Figures were moved to appendix C, which lists hyperparameters.');
    expect(follow(PAGE, next, PARAGRAPH)).toEqual({ found: false });
  });

  it('a row whose neighbour holds the same number', () => {
    const next = PAGE.replace('<tr><td>ours, seed 2</td><td>61.6</td></tr>', '');
    expect(follow(PAGE, next, at('td', '61.6', 1)).found).toBe(false);
  });

  it('one of two pictures without a description, once one is gone', () => {
    const two = `<html><body><p>Two pictures follow here.</p><img src="data:,a"><img src="data:,b"></body></html>`;
    expect(follow(two, two.replace('<img src="data:,a">', '').replace('data:,b', 'data:,c'), at('img', ''))).toEqual({ found: false });
  });
});

it('rates likeness by what two texts share', () => {
  expect(likeness('the same words', 'the same words')).toBe(1);
  expect(likeness('', '')).toBe(0);
  expect(likeness('Revenue grew in Europe', 'Bananas are yellow')).toBeLessThan(0.3);
});

describe('through the API', () => {
  let server: TestServer;
  let owner: SignedInUser;
  let colleague: SignedInUser;

  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    owner = await signIn(server, 'owner@example.com');
    colleague = await signIn(server, 'colleague@example.com');
  });
  afterEach(() => server.close());

  it('keeps a comment over three versions, and brings it back when its paragraph returns', async () => {
    const page = await owner.publish({ type: 'html', content: PAGE });
    await owner.as(`/api/artifacts/${page.id}/sharing/people`, jsonBody({ email: 'colleague@example.com' }));
    const made = await colleague.as(`/api/artifacts/${page.id}/comments`, jsonBody({ body: 'By how much?', position: { path: PARAGRAPH(PAGE) } }));
    expect(made.status).toBe(201);

    let version = 1;
    const publish = async (content: string) => {
      const response = await owner.as(`/api/artifacts/${page.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, baseVersion: version }),
      });
      expect(response.status).toBe(200);
      version += 1;
      const { threads } = (await (await owner.as(`/api/artifacts/${page.id}/comments`)).json()) as {
        threads: { anchorLost: boolean; anchorDrifted: boolean; anchor: { path: string } }[];
      };
      return threads[0]!;
    };

    const second = PAGE.replace('<body>', `<body>${NEW_SECTION}`);
    expect(await publish(second)).toMatchObject({ anchorLost: false, anchorDrifted: false, anchor: { path: PARAGRAPH(second) } });
    const third = second.replace('by four points', 'by 4.1 points');
    expect(await publish(third)).toMatchObject({ anchorLost: false, anchorDrifted: true });
    const without = third.replace(/<p>The new baseline.*?<\/p>/, '');
    expect(await publish(without)).toMatchObject({ anchorLost: true });
    const again = third.replace('<body>', '<body><p>One more line at the very top.</p>');
    expect(await publish(again)).toMatchObject({ anchorLost: false, anchor: { path: PARAGRAPH(again) } });
  });
});
