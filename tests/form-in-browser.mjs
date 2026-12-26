// Opens the form of the step in the flow editor of a real Directus, uses it with the mouse and looks at what was saved.
//   LIVE=1 reads the public list of the API instead of tests/models.json (for the picture in the readme).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const PROJECT = 'http://localhost:8055';
const headers = { authorization: `Bearer ${process.env.ADMIN_TOKEN}`, 'content-type': 'application/json' };
const MODELS = JSON.parse(readFileSync(new URL('./models.json', import.meta.url)));

async function directus(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(PROJECT + path, { method, headers, body: body && JSON.stringify(body) });
  return (await response.json()).data;
}

mkdirSync('look', { recursive: true });
const flow = await directus('/flows', { name: 'Product pictures', status: 'active', trigger: 'manual', options: { collections: ['directus_files'] } });
const step = await directus('/operations', {
  flow: flow.id, name: 'Imagera', key: 'picture', type: 'imagera', position_x: 20, position_y: 1, options: { kind: 'image', model: 'seedream-5-5' },
});
await directus(`/flows/${flow.id}`, { operation: step.id }, 'PATCH');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
const wrong = [];
page.on('pageerror', (error) => wrong.push(error.message));
if (!process.env.LIVE) {
  await page.route('https://api.imagera.ai/**', (route) => {
    const url = new URL(route.request().url());
    const one = MODELS.find(({ id }) => url.pathname === `/v1/models/${id}`);
    const locked = { id: 'locked', name: 'Locked', description: 'Needs the signed agreement (18 or older)' };
    const rows = [...MODELS.filter(({ output_type: type }) => type === url.searchParams.get('output_type')), locked];
    return route.fulfill({ json: one ?? { data: rows, next_cursor: null }, headers: { 'access-control-allow-origin': '*' } });
  });
}

await page.goto(`${PROJECT}/admin/login`);
await page.locator('input[type=email], input[autocomplete=username]').first().fill('admin@example.com');
await page.locator('input[type=password]').first().fill('only-for-this-test');
await page.locator('button[type=submit]').first().click();
await page.waitForURL((url) => !url.pathname.includes('login'));

const form = page.locator('.v-drawer, .drawer, [role=dialog]').last();
async function open() {
  for (const base of ['settings/flows', 'flows']) {
    await page.goto(`${PROJECT}/admin/${base}/${flow.id}/${step.id}`);
    try {
      return await form.getByText('What to make').first().waitFor({ timeout: 12_000 });
    } catch { /* Another version of Directus keeps the flows elsewhere. */ }
  }
  await page.screenshot({ path: 'look/not-found.png' });
  throw new Error('The form did not open');
}
const labels = async () => (await form.locator('.field .type-label .field-name, .field .field-label .field-name').allInnerTexts()).map((text) => text.trim());
const line = (label) => form.locator('.field').filter({ has: page.locator('.field-name', { hasText: new RegExp(`^\\s*${label}\\s*\\*?\\s*$`) }) }).first();

await open();
await line('Prompt').waitFor({ timeout: 10_000 });
await page.waitForTimeout(500);
await page.screenshot({ path: 'look/picture.png' });
const first = await labels();
console.log(first.join(' | '));
assert.ok(first.indexOf('Prompt') > first.indexOf('Model'), 'the settings of the model stand below the model');
assert.ok(first.includes('Size') && first.includes('Aspect Ratio'));
assert.ok(!first.some((label) => /checker|safety/i.test(label)), 'the content filter is not offered');

await line('Prompt').locator('textarea').fill('A red bike by a lake');
await line('Size').locator('.v-input, .v-select, input').first().click();
await page.locator('.v-list-item, .v-menu-content [role=option]').getByText('2K', { exact: true }).last().click();
await line('Files').locator('.v-checkbox, [role=checkbox]').first().click();
await line('Access token').waitFor();
await page.waitForTimeout(400);
await page.screenshot({ path: 'look/saving.png', fullPage: true });

await line('Model').locator('.v-input, .v-select, input').first().click();
await page.waitForTimeout(400);
await page.screenshot({ path: 'look/models.png' });
assert.equal(await page.getByText('Locked', { exact: true }).count(), 0, 'a model that needs an agreement is not offered');
await page.keyboard.press('Escape');

await page.locator('.v-drawer header button, .header-bar button, [role=dialog] header button').last().click();
await page.waitForTimeout(800);
const saveFlow = page.locator('header button, .header-bar button').last();
if (await saveFlow.isEnabled()) await saveFlow.click();
await page.waitForTimeout(1500);
await page.screenshot({ path: 'look/flow.png' });
const { options } = await directus(`/operations/${step.id}`);
console.log(JSON.stringify(options));
assert.equal(options.input_prompt, 'A red bike by a lake');
assert.equal(options.input_size, '2K');
assert.equal(options.save, true);
assert.equal(options.project, PROJECT);
assert.deepEqual(wrong, []);
await browser.close();
console.log('ok     the form');
