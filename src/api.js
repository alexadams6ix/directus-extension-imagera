import { request, sleep } from 'directus:api';
import { version } from '../package.json';
import { findWrong, toInput } from './input.js';

/** This half runs in the sandbox of Directus: it can only reach the addresses named in package.json, and sleep. */

const API = 'https://api.imagera.ai/v1';
const ENDED = ['COMPLETED', 'FAILED', 'CANCELLED'];
/** Busy or out of reach: asking again can help. 409: the first try under the same number is still being accepted. */
const AGAIN = [undefined, 408, 409, 425, 429, 500, 502, 503, 504];
/** The sandbox passes on the number of a refusal, but not its text. */
const REASONS = {
  401: 'The API key is missing or wrong. You make keys at https://platform.imagera.ai/keys',
  402: 'The balance is too low. You add funds at https://platform.imagera.ai/billing',
  404: 'Imagera does not know this model.',
  422: 'The model did not accept these settings.',
  429: 'Too many runs at once, or the key has reached its spending limit.',
  451: 'The content filter of the model refused this input. Nothing was charged.',
};

const statusOf = (error) => Number(/status code (\d+)/.exec(error.message)?.[1]) || undefined;

async function call(path, { key, method = 'GET', body, headers, until = Date.now() + 60_000 }) {
  for (let pause = 1000; ; pause = Math.min(pause * 2, 15_000)) {
    try {
      const { data } = await request(API + path, {
        method,
        body,
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': `directus-extension-imagera/${version}`, ...headers },
      });
      return data;
    } catch (error) {
      const status = statusOf(error);
      if (!AGAIN.includes(status) || Date.now() + pause > until) {
        throw new Error(REASONS[status] ?? `Imagera cannot be reached: ${error.message}`);
      }
      await sleep(pause);
    }
  }
}

const pageOf = (id) => `https://platform.imagera.ai/requests?request=${encodeURIComponent(id)}`;

async function finish(id, { key, minutes, until }) {
  const path = `/queue/requests/${encodeURIComponent(id)}`;
  for (let pause = 1500; ; pause = Math.min(pause * 1.25, 10_000)) {
    const state = await call(`${path}/status`, { key, until });
    if (state.status === 'COMPLETED') return { ...await call(path, { key }), cost: state.cost?.usd ?? null };
    if (ENDED.includes(state.status)) throw new Error(`${state.error?.message ?? `The run ended as ${state.status}.`} ${pageOf(id)}`);
    if (Date.now() + pause > until) {
      throw new Error(`Still running after ${minutes} minutes. The run goes on without this step: ${pageOf(id)}`);
    }
    await sleep(pause);
  }
}

/** Directus fetches the file itself, so it does not have to fit into the sandbox. */
async function keep(url, { project, token, folder, title }) {
  try {
    const { data } = await request(`${project.replace(/\/+$/, '')}/files/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { url, data: { title, tags: ['ai-generated'], ...(folder && { folder }) } },
    });
    if (!data?.data?.id) throw new Error('the token may add files, but not read them');
    return data.data.id;
  } catch (error) {
    throw new Error(`The file is ready, but the project did not take it (${error.message}). Check the address of the project, and whether the access token may create and read files. The file: ${url}`);
  }
}

async function run(options) {
  const { key, model, save, project, token, folder } = options;
  if (!key) throw new Error(REASONS[401]);
  if (!model) throw new Error('Choose a model first.');
  if (save && !(project && token)) throw new Error('To keep the files, this step needs the address of the project and an access token.');
  const minutes = Number(options.minutes) || 10;
  const until = Date.now() + minutes * 60_000;
  const name = encodeURIComponent(model);

  const { input_schema: schema } = await call(`/models/${name}`, { key });
  const input = toInput(options, schema);
  const wrong = findWrong(input, schema);
  if (wrong.length) throw new Error(wrong.join('\n'));
  const most = Number(options.limit);
  if (most > 0) {
    // When a backup server takes over, a run can cost more than its price, up to held_usd.
    const { usd, held_usd: highest = usd } = await call(`/estimate/${name}`, { key, method: 'POST', body: input });
    if (highest > most) throw new Error(`This run could cost $${highest}, and the step may spend $${most} at most. Nothing was charged.`);
  }

  // If the answer gets lost, the second try with the same key returns the first run, and it is charged once.
  const once = `directus-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const { request_id: id } = await call(`/queue/${name}`, { key, method: 'POST', body: input, headers: { 'Idempotency-Key': once }, until });
  const result = await finish(id, { key, minutes, until });

  // The extras are what a model makes beside its result when asked, such as the last frame of a clip.
  const made = [...['images', 'videos', 'audio', 'files'].flatMap((kind) => result[kind] ?? []), ...Object.values(result.extras ?? {})];
  const urls = made.map(({ url }) => url);
  const title = String(options.title || input.prompt || input.text || model).slice(0, 100);
  const files = [];
  if (save) for (const url of urls) files.push(await keep(url, { project, token, folder, title }));
  return { request_id: id, model, cost: result.cost, url: urls[0] ?? null, urls, file: files[0] ?? null, files };
}

export default {
  id: 'imagera',
  async handler(options) {
    try {
      return await run(options);
    } catch (error) {
      // Directus shows an Error as {} in the log of the flow. JSON as text becomes an object there, {{ $last.message }}.
      throw JSON.stringify({ message: error.message });
    }
  },
};
