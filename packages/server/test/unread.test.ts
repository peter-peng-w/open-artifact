import { it, expect, beforeEach, afterEach } from 'vitest';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';

/** What the home page calls unread, for the person whose agent publishes and for a co-author. */

interface Unread {
  id: string;
  title: string;
  folderName: string | null;
  ownerName: string | null;
  unread: { isNew: boolean; updated: boolean; comments: number };
}

let server: TestServer;
let owner: SignedInUser;
let coauthor: SignedInUser;
let folderId: string;

const html = (words: string) => `<!doctype html><html><body><h1>Run</h1><p>${words}</p></body></html>`;
const put = (body: unknown) => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function unread(user: SignedInUser): Promise<Unread[]> {
  const response = await user.as('/api/unread');
  expect(response.status).toBe(200);
  return ((await response.json()) as { artifacts: Unread[] }).artifacts;
}
const open = async (user: SignedInUser, id: string, version: number) =>
  expect((await user.as(`/api/artifacts/${id}/seen`, put({ version }))).status).toBe(200);
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  coauthor = await signIn(server, 'coauthor@example.com');
  folderId = ((await (await owner.as('/api/folders', jsonBody({ name: 'Project A' }))).json()) as { id: string }).id;
  await owner.as(`/api/folders/${folderId}/sharing/people`, jsonBody({ email: 'coauthor@example.com', role: 'commenter' }));
});
afterEach(() => server.close());

async function filed(words = 'First numbers are in.'): Promise<string> {
  const artifact = await owner.publish({ type: 'html', content: html(words), title: 'Run 12' });
  expect((await owner.as(`/api/artifacts/${artifact.id}/folder`, put({ folderId }))).status).toBeLessThan(300);
  return artifact.id;
}

it('is new to everybody until each of them opens it, the owner included', async () => {
  const id = await filed();
  expect(await unread(owner)).toMatchObject([{ id, folderName: 'Project A', ownerName: null, unread: { isNew: true, updated: false, comments: 0 } }]);
  expect(await unread(coauthor)).toMatchObject([{ id, folderName: 'Project A', ownerName: 'owner@example.com', unread: { isNew: true } }]);

  await open(owner, id, 1);
  expect(await unread(owner)).toEqual([]);
  expect(await unread(coauthor)).toHaveLength(1);
});

it('is unread again after it is published again', async () => {
  const id = await filed();
  await open(owner, id, 1);
  await open(coauthor, id, 1);
  await owner.as(`/api/artifacts/${id}`, put({ content: html('Second numbers are in.'), baseVersion: 1 }));
  for (const person of [owner, coauthor]) {
    expect(await unread(person)).toMatchObject([{ id, unread: { isNew: false, updated: true, comments: 0 } }]);
  }
  // A tab still showing the old version does not count as having read the new one.
  await open(owner, id, 1);
  expect(await unread(owner)).toHaveLength(1);
  await open(owner, id, 2);
  expect(await unread(owner)).toEqual([]);
});

it('counts other people’s comments since it was last open, and never one’s own', async () => {
  const id = await filed();
  await open(owner, id, 1);
  await open(coauthor, id, 1);
  await tick();
  const thread = (await (await coauthor.as(`/api/artifacts/${id}/comments`, jsonBody({ body: 'Which seed?' }))).json()) as { id: string };
  await coauthor.as(`/api/artifacts/${id}/comments`, jsonBody({ body: 'And how many steps?' }));
  expect(await unread(owner)).toMatchObject([{ id, unread: { isNew: false, updated: false, comments: 2 } }]);
  expect(await unread(coauthor)).toEqual([]);

  const opened = await owner.as(`/api/artifacts/${id}/seen`, put({ version: 1 }));
  expect(await opened.json()).toEqual({ before: { isNew: false, updated: false, comments: 2 } });
  await tick();
  await owner.as(`/api/comments/threads/${thread.id}/replies`, jsonBody({ body: 'Seed 1.' }));
  expect(await unread(owner)).toEqual([]);
  expect(await unread(coauthor)).toMatchObject([{ id, unread: { comments: 1 } }]);
});

it('takes what the bell said about it with it', async () => {
  const id = await filed();
  await open(owner, id, 1);
  await tick();
  await coauthor.as(`/api/artifacts/${id}/comments`, jsonBody({ body: '@owner@example.com which seed?' }));
  const bell = async () => ((await (await owner.as('/api/notifications')).json()) as { unread: number }).unread;
  expect(await bell()).toBe(1);
  await open(owner, id, 1);
  expect(await bell()).toBe(0);
});

it('stays unread when it is only read through the API, which is the agent reading', async () => {
  const id = await filed();
  await owner.as(`/api/artifacts/${id}`);
  await owner.as(`/api/artifacts/${id}/comments`);
  expect(await unread(owner)).toHaveLength(1);
});

it('says nothing about what a person cannot open', async () => {
  const hidden = await owner.publish({ type: 'html', content: html('Private notes.'), title: 'Private' });
  expect(await unread(coauthor)).toEqual([]);
  expect((await coauthor.as(`/api/artifacts/${hidden.id}/seen`, put({ version: 1 }))).status).toBe(404);

  const id = await filed();
  expect(await unread(coauthor)).toMatchObject([{ id }]);
  await owner.as(`/api/folders/${folderId}/sharing/people/coauthor@example.com`, { method: 'DELETE' });
  expect(await unread(coauthor)).toEqual([]);
});

it('clears everything at once, for that person only', async () => {
  await filed();
  await filed('Another page.');
  expect((await owner.as('/api/unread/clear', { method: 'POST' })).status).toBe(204);
  expect(await unread(owner)).toEqual([]);
  expect(await unread(coauthor)).toHaveLength(2);
});

it('refuses a version that is not one', async () => {
  const id = await filed();
  expect((await owner.as(`/api/artifacts/${id}/seen`, put({ version: 'two' }))).status).toBe(400);
});
