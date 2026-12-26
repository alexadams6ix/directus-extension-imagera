// Opens the step in the flow editor of a real Directus, uses its form with the mouse and looks at what was saved.
//   node tests/form-in-browser.mjs            the test, with the models of tests/models.json
//   node tests/form-in-browser.mjs pictures   the pictures of the readme, with the public list of the API
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const PROJECT = 'http://localhost:8055';
const MODELS = JSON.parse(readFileSync(new URL('./models.json', import.meta.url)));
const forPictures = process.argv[2] === 'pictures';

async function directus(path, body, method = body ? 'POST' : 'GET') {
  const headers = { authorization: `Bearer ${process.env.ADMIN_TOKEN}`, 'content-type': 'application/json' };
  const response = await fetch(PROJECT + path, { method, headers, body: body && JSON.stringify(body) });
  const answer = await response.json();
  if (answer.errors) throw new Error(`${method} ${path}: ${answer.errors[0].message}`);
  return answer.data;
}

async function makeFlow(name, options, steps) {
  const flow = await directus('/flows', { name, status: 'active', trigger: 'manual', options });
  const ids = {};
  let next = null;
  for (const [index, step] of [...steps.entries()].reverse()) {
    next = (await directus('/operations', { flow: flow.id, position_x: 20 + 19 * index, position_y: 1, resolve: next, ...step })).id;
    ids[step.key] = next;
  }
  await directus(`/flows/${flow.id}`, { operation: next }, 'PATCH');
  return { id: flow.id, ...ids };
}

mkdirSync('look', { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage(forPictures
  ? { viewport: { width: 1360, height: 1000 }, deviceScaleFactor: 2 }
  : { viewport: { width: 1280, height: 1900 } });
const wrong = [];
page.on('pageerror', (error) => wrong.push(error.message));

/** Directus asks new projects about their licence or their owner. The test leaves that for later. */
async function closeQuestions() {
  const later = page.getByRole('button', { name: /^(skip|remind later)$/i });
  await later.waitFor({ timeout: 4000 }).then(() => later.click(), () => {});
}

async function open(path, sign) {
  for (const base of ['settings/flows', 'flows']) {
    await page.goto(`${PROJECT}/admin/${base}/${path}`);
    if (await page.getByText(sign, { exact: true }).first().waitFor({ timeout: 10_000 }).then(() => true, () => false)) return;
  }
  await page.screenshot({ path: 'look/not-found.png' });
  throw new Error(`${sign} did not appear`);
}

await page.goto(`${PROJECT}/admin/login`);
await page.locator('input[type=email], input[autocomplete=username]').first().fill('admin@example.com');
await page.locator('input[type=password]').first().fill('only-for-this-test');
await page.locator('button[type=submit]').first().click();
await page.waitForURL((url) => !url.pathname.includes('login'));
await closeQuestions();

if (forPictures) {
  const ids = ['{{ $trigger.body.keys[0] }}'];
  const flow = await makeFlow('Product pictures', { collections: ['products'], location: 'item' }, [
    { name: 'Read the product', key: 'product', type: 'item-read', options: { collection: 'products', key: ids } },
    { name: 'Make the picture', key: 'picture', type: 'imagera', options: {
      kind: 'image', model: 'seedream-5-5', input_prompt: 'A product photo of {{ product.name }} on a light table', input_size: '2K',
    } },
    { name: 'Save it with the product', key: 'done', type: 'item-update', options: { collection: 'products', key: ids, payload: { image: '{{ picture.file }}' } } },
  ]);
  await open(flow.id, 'Make the picture');
  await closeQuestions();
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'look/flow.png' });
  await open(`${flow.id}/${flow.picture}`, 'Prompt');
  await closeQuestions();
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'look/form.png' });
  await browser.close();
  process.exit();
}

await page.route('https://api.imagera.ai/**', (route) => {
  const url = new URL(route.request().url());
  const one = MODELS.find(({ id }) => url.pathname === `/v1/models/${id}`);
  const locked = { id: 'locked', name: 'Locked', description: 'Needs the signed agreement (18 or older)' };
  const rows = [...MODELS.filter(({ output_type: type }) => type === url.searchParams.get('output_type')), locked];
  return route.fulfill({ json: one ?? { data: rows, next_cursor: null }, headers: { 'access-control-allow-origin': '*' } });
});

const flow = await makeFlow('Form', { collections: ['directus_files'] }, [
  { name: 'Imagera', key: 'picture', type: 'imagera', options: { kind: 'image', model: 'seedream-5-5' } },
]);
await open(`${flow.id}/${flow.picture}`, 'Prompt');
await closeQuestions();

const labels = async () => (await page.locator('.field .field-name').allInnerTexts()).map((text) => text.replace('*', '').trim());
const line = (label) => page.locator('.field').filter({ has: page.locator('.field-name', { hasText: new RegExp(`^\\s*${label}\\s*\\*?\\s*$`) }) }).first();
/** Opens a dropdown and returns its rows. */
async function choose(label, choice) {
  await line(label).locator('.v-input, .v-select, [role=combobox]').first().click();
  await page.waitForTimeout(400);
  const rows = page.locator('.v-menu-popper .v-list-item, .v-menu-content .v-list-item, [role=listbox] [role=option]');
  const names = (await rows.allInnerTexts()).map((text) => text.trim());
  if (choice) await rows.filter({ hasText: new RegExp(`^\\s*${choice}\\s*$`) }).first().click();
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  return names;
}

const first = await labels();
console.log(first.join(' | '));
assert.ok(first.indexOf('Prompt') > first.indexOf('Model'), 'the settings of the model stand below the model');
assert.ok(first.includes('Size') && first.includes('Aspect ratio'));
assert.ok(!first.some((label) => /checker|safety/i.test(label)), 'the content filter is not offered');
await page.screenshot({ path: 'look/picture.png' });

await line('Prompt').locator('textarea').fill('A red bike by a lake');
assert.deepEqual((await choose('Size', '2K')).filter((name) => /^\dK|^1\.5K/.test(name)), ['1K', '1.5K', '2K', '3K']);
const models = await choose('Model');
console.log(models.join(' | '));
assert.ok(models.includes('Seedream 5.5 Edit') && !models.includes('Locked'), 'a model that needs an agreement is not offered');
await line('Files').locator('.v-checkbox, [role=checkbox]').first().click();
await line('Access token').waitFor();
await page.screenshot({ path: 'look/saving.png' });

await choose('What to make', 'Video');
await choose('Model', 'HappyWan');
await line('Duration').waitFor();
await page.waitForTimeout(400);
await page.screenshot({ path: 'look/video.png' });
assert.ok(!(await labels()).includes('Size'), 'settings of the old model are gone');
assert.equal(await line('Prompt').locator('textarea').inputValue(), 'A red bike by a lake', 'the prompt stays');

await page.locator('header, .header-bar').getByRole('button').last().click().catch(() => {});
await page.getByRole('button', { name: /^done$/i }).click({ timeout: 2000 }).catch(() => {});
await page.waitForTimeout(800);
await page.screenshot({ path: 'look/after.png' });
assert.deepEqual(wrong, []);
await browser.close();
console.log('ok     the form');
