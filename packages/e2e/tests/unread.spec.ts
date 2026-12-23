import { test, expect, type Browser, type Page } from '@playwright/test';
import { startServer, type RunningServer } from '../src/server.js';

/**
 * The home page saying what has not been read, for the person whose agent
 * publishes and for the co-author they share a folder with.
 */

const page1 = (extra = '') => `<!doctype html><html><head><title>Run 12</title></head><body>${extra}
  <h1>Run 12</h1><p>Leave-one-out matters most when there are few rollouts per prompt.</p>
  <p><a class="out" href="https://example.com/">The code</a> <a class="in" href="#end">The end</a></p>
  <div style="height:3000px"></div><p id="end">The end.</p></body></html>`;

let server: RunningServer;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server.stop();
});

const json = (method: string, body: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const unread = (page: Page) => page.getByRole('region', { name: 'Unread' });

async function browserFor(browser: Browser, email: string): Promise<Page> {
  const cookie = await server.signInAs(email);
  const context = await browser.newContext();
  await context.addCookies([{ name: 'oa_session', value: cookie.split('=').slice(1).join('='), url: server.baseUrl }]);
  return context.newPage();
}

test('a page, a comment on it and a new version each show up once, to whoever has not seen them', async ({ page, context, browser }) => {
  const artifact = await server.publish({ type: 'html', content: page1() });
  const folder = (await (await server.as('/api/folders', json('POST', { name: 'Project A' }))).json()) as { id: string };
  await server.as(`/api/artifacts/${artifact.id}/folder`, json('PUT', { folderId: folder.id }));
  await server.as(`/api/folders/${folder.id}/sharing/people`, json('POST', { email: 'coauthor@example.com', role: 'commenter' }));
  await server.signInBrowser(context);
  const coauthor = await browserFor(browser, 'coauthor@example.com');

  // New to both, and opening it is reading it.
  for (const person of [page, coauthor]) {
    await person.goto(server.baseUrl);
    await expect(unread(person).getByRole('listitem')).toHaveText([/Run 12.*Project A.*New/s]);
    await unread(person).getByRole('link', { name: /Run 12/ }).click();
    await expect(person.frameLocator('iframe').locator('h1')).toBeVisible();
    await person.goto(server.baseUrl);
    await expect(person.getByRole('heading', { name: 'Shared with you' })).toBeVisible();
    await expect(unread(person)).toHaveCount(0);
  }

  // The co-author points at a paragraph and asks something.
  await coauthor.goto(`${server.baseUrl}/a/${artifact.slug}`);
  await coauthor.getByRole('button', { name: 'Click to comment' }).click();
  await coauthor.frameLocator('iframe').getByText('Leave-one-out matters').click();
  await coauthor.locator('[data-oa-composer] textarea').fill('How much, for two rollouts?');
  await coauthor.getByRole('button', { name: 'Send' }).click();
  await expect(coauthor.locator('[data-oa-composer]')).toHaveCount(0);

  await page.goto(server.baseUrl);
  await expect(unread(page).getByRole('listitem')).toHaveText([/Run 12.*1 comment/s]);
  await unread(page).getByRole('link', { name: /Run 12/ }).click();
  await expect(page.getByText('How much, for two rollouts?')).toBeVisible();

  // The agent rewrites the page with something new on top. The comment is still on its paragraph.
  await server.update({
    id: artifact.id,
    content: page1('<h2>Update</h2><p>All three seeds were run again.</p>').replace('matters most when there are few', 'matters most with only two'),
    baseVersion: 1,
  });
  await coauthor.goto(server.baseUrl);
  await expect(unread(coauthor).getByRole('listitem')).toHaveText([/Run 12.*Updated/s]);
  await unread(coauthor).getByRole('link', { name: /Run 12/ }).click();
  await coauthor.getByRole('button', { name: /show comments/i }).click();
  await expect(coauthor.getByText(/rewritten since the comment was left/i)).toBeVisible();
  await expect(coauthor.getByText(/no longer in the page/i)).toHaveCount(0);
});

test('a link off the page opens in its own tab, and one within it scrolls', async ({ page, context }) => {
  const artifact = await server.publish({ type: 'html', content: page1() });
  await server.signInBrowser(context);
  await page.goto(`${server.baseUrl}/a/${artifact.slug}`);
  const frame = page.frameLocator('iframe');

  await frame.locator('.in').click();
  await expect(frame.locator('#end')).toBeInViewport();
  expect(context.pages()).toHaveLength(1);

  const [opened] = await Promise.all([context.waitForEvent('page'), frame.locator('.out').click()]);
  expect(opened).toBeTruthy();
  await expect(frame.locator('h1')).toHaveText('Run 12');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the title of an unread page can be read', async ({ page, context }) => {
    await server.publish({ type: 'html', content: page1() });
    await server.signInBrowser(context);
    await page.goto(server.baseUrl);
    const title = unread(page).getByText('Run 12');
    await expect(title).toBeVisible();
    expect((await title.boundingBox())!.width).toBeGreaterThan(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
