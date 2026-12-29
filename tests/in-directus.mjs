// Runs the step inside a real Directus (see .github/workflows/test.yml) and compares what came out with what was asked.
import assert from 'node:assert/strict';

const PROJECT = 'http://localhost:8055';
const TOKEN = process.env.ADMIN_TOKEN;

async function directus(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(PROJECT + path, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  const answer = text ? JSON.parse(text) : null;
  if (answer?.errors) throw new Error(`${method} ${path}: ${answer.errors[0].message}`);
  return answer;
}

const world = async (method = 'GET') => (await fetch('http://localhost:8080', { method })).json();

let folder;
let before;
const base = () => ({ kind: 'image', model: 'seedream-5-5', key: '{{ $env.IMAGERA_API_KEY }}' });
const saving = () => ({ save: true, project: 'https://directus.test/', token: TOKEN, folder });

/** Makes a flow, runs it once and returns what its last step returned. */
async function runFlow(trigger, options, steps, payload) {
  await world('DELETE');
  // The free edition of Directus 12 keeps five flows.
  if (before) await directus(`/flows/${before}`, null, 'DELETE');
  const { data: flow } = await directus('/flows', {
    name: 'Test', status: 'active', trigger, accountability: 'all', options: { async: false, return: '$last', ...options },
  });
  before = flow.id;
  let next = null;
  for (const [index, step] of [...steps.entries()].reverse()) {
    const place = { flow: flow.id, name: step.key, position_x: 20 + 18 * index, position_y: 1, resolve: next };
    next = (await directus('/operations', { ...place, ...step })).data.id;
  }
  await directus(`/flows/${flow.id}`, { operation: next }, 'PATCH');
  const started = Date.now();
  const answer = await directus(`/flows/trigger/${flow.id}`, payload);
  return { answer, flow: flow.id, seconds: (Date.now() - started) / 1000, ...await world() };
}

const run = (options, payload = {}) => (
  runFlow('webhook', { method: 'POST' }, [{ key: 'imagera', type: 'imagera', options: { ...base(), ...options } }], payload)
);

const starts = (calls) => calls.filter(({ path }) => /^\/v1\/queue\/[^/]+$/.test(path));
const said = ({ answer }) => answer?.message ?? JSON.stringify(answer);

const tests = {
  async 'a picture lands in the files of the project'() {
    const { answer, calls, runs } = await run(
      { ...saving(), input_prompt: 'A {{ $trigger.body.colour }} bike', input_size: '2K', input_background: '', input_of_another_model: 'x' },
      { colour: 'red' },
    );
    assert.deepEqual(starts(calls)[0].body, { prompt: 'A red bike', size: '2K' });
    assert.equal(runs.length, 1);
    assert.equal(answer.cost, 0.056);
    assert.deepEqual(answer.urls, [1, 2].map((n) => `https://media.test/${answer.request_id}-${n}.png?signature=abc`));
    assert.equal(answer.url, answer.urls[0]);
    assert.equal(answer.files.length, 2);
    const { data: file } = await directus(`/files/${answer.file}`);
    assert.equal(file.title, 'A red bike');
    assert.equal(file.type, 'image/png');
    assert.equal(file.folder, folder);
    assert.ok(Number(file.filesize) > 0);
    assert.match(calls[0].agent, /^directus-extension-imagera\/\d/);
  },
  async 'without saving, the step returns links only'() {
    const { answer } = await run({ input_prompt: 'A bike' });
    assert.equal(answer.file, null);
    assert.equal(answer.urls.length, 2);
  },
  async 'the model and its settings can come from the flow'() {
    const { answer, calls } = await run({ model: '{{ $trigger.body.model }}', input: { prompt: '{{ $trigger.body.title }}', size: '1K' } }, { model: 'seedream-5-5', title: 'A boat' });
    assert.deepEqual(starts(calls)[0].body, { prompt: 'A boat', size: '1K' });
    assert.equal(answer.urls.length, 2);
  },
  async 'a lost answer does not start a second run'() {
    const { answer, calls, runs } = await run({ input_prompt: 'A bike [lost]' });
    assert.equal(starts(calls).length, 2);
    assert.equal(runs.length, 1);
    assert.equal(answer.urls.length, 2);
  },
  async 'a file beside the result comes last'() {
    const { answer } = await run({ input_prompt: 'A kite [last frame]' });
    assert.equal(answer.urls.length, 3);
    assert.match(answer.urls[2], /-last\.png/);
    assert.equal(answer.url, answer.urls[0]);
  },
  async 'a busy API is asked again'() {
    const { answer, runs } = await run({ input_prompt: 'A bike [busy]' });
    assert.equal(runs.length, 1);
    assert.equal(answer.urls.length, 2);
  },
  async 'a run dearer than the limit does not start'() {
    const result = await run({ input_prompt: 'A bike', limit: '0.05' });
    assert.equal(result.runs.length, 0);
    assert.match(said(result), /\$0\.056.*\$0\.05 at most/);
  },
  async 'a run below the limit starts'() {
    const { answer } = await run({ input_prompt: 'A bike', limit: '0.06' });
    assert.equal(answer.urls.length, 2);
  },
  async 'the limit counts what a run can cost at most'() {
    const result = await run({ input_prompt: 'A bike [backup]', limit: '0.06' });
    assert.equal(result.runs.length, 0);
    assert.match(said(result), /\$0\.08/);
  },
  async 'a failed run says why'() {
    assert.match(said(await run({ input_prompt: 'A bike [fail]' })), /could not finish.*req_1/s);
  },
  async 'a run that takes too long says where it is'() {
    const result = await run({ input_prompt: 'A bike [slow]', minutes: '0.1' });
    assert.match(said(result), /Still running after 0\.1 minutes.*req_1/s);
    assert.ok(result.seconds < 15, `${result.seconds} s`);
  },
  async 'a wrong key is named'() {
    assert.match(said(await run({ key: 'ima_sk_wrong', input_prompt: 'A bike' })), /key/i);
  },
  async 'a missing setting is named'() {
    const result = await run({ input_size: '2K' });
    assert.equal(result.runs.length, 0);
    assert.match(said(result), /prompt/);
  },
  async 'a setting that does not fit is named'() {
    const result = await run({ input_prompt: 'A bike', input_size: '9K' });
    assert.equal(result.runs.length, 0);
    assert.match(said(result), /size/);
  },
  async 'saving without a token stops before the run'() {
    const result = await run({ input_prompt: 'A bike', save: true, project: 'https://directus.test' });
    assert.equal(result.runs.length, 0);
    assert.match(said(result), /access token/);
  },
  async 'a token without rights is named, and the file is not lost'() {
    assert.match(said(await run({ ...saving(), token: 'wrong', input_prompt: 'A bike' })), /access token.*https:\/\/media\.test/s);
  },
  async 'the button of the readme fills in the picture of a product'() {
    await directus('/collections', {
      collection: 'products', schema: {}, meta: {},
      fields: [
        { field: 'id', type: 'integer', schema: { is_primary_key: true, has_auto_increment: true }, meta: { hidden: true } },
        { field: 'name', type: 'string', schema: {}, meta: { interface: 'input' } },
        { field: 'image', type: 'uuid', schema: {}, meta: { interface: 'file-image', special: ['file'] } },
      ],
    });
    const { data: product } = await directus('/items/products', { name: 'blue cup' });
    const ids = ['{{ $trigger.body.keys[0] }}'];
    const prompt = 'A product photo of {{ product.name }} on a light table';
    const { answer } = await runFlow('manual', { collections: ['products'], location: 'item' }, [
      { key: 'product', type: 'item-read', options: { collection: 'products', key: ids } },
      { key: 'picture', type: 'imagera', options: { ...base(), ...saving(), input_prompt: prompt } },
      { key: 'done', type: 'item-update', options: { collection: 'products', key: ids, payload: { image: '{{ picture.file }}' } } },
    ], { collection: 'products', keys: [product.id] });
    assert.equal(answer, product.id);
    const { data: after } = await directus(`/items/products/${product.id}`);
    const { data: image } = await directus(`/files/${after.image}`);
    assert.equal(image.title, 'A product photo of blue cup on a light table');
  },
  async 'a key from the environment stays out of the log of the flow'() {
    const { flow } = await run({ input_prompt: 'A bike' });
    const { data } = await directus(`/revisions?filter[collection][_eq]=directus_flows&filter[item][_eq]=${flow}&fields=data&limit=-1`);
    const text = JSON.stringify(data);
    assert.match(text, /A bike/);
    assert.ok(!text.includes(process.env.IMAGERA_API_KEY));
  },
  async 'a key that is typed into the step stands in the log'() {
    const { flow } = await run({ input_prompt: 'A bike', key: 'ima_sk_typed' });
    const { data } = await directus(`/revisions?filter[collection][_eq]=directus_flows&filter[item][_eq]=${flow}&fields=data&limit=-1`);
    assert.match(JSON.stringify(data.filter((row) => row.data.steps)), /ima_sk_typed/);
  },
};

folder = (await directus('/folders', { name: 'Made with AI' })).data.id;
const { data: info } = await directus('/server/info');
console.log('Directus', info.version);
let wrong = 0;
const only = process.argv[2];
for (const [name, test] of Object.entries(tests)) {
  if (only && !name.includes(only)) continue;
  try {
    await test();
    console.log(`ok     ${name}`);
  } catch (error) {
    wrong += 1;
    console.log(`WRONG  ${name}\n       ${error.message.replaceAll('\n', '\n       ')}`);
  }
}
process.exit(wrong ? 1 : 0);
