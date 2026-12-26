import { request, sleep } from 'directus:api';
import { version } from '../package.json';
import { toInput } from './input.js';

/** This half runs in the sandbox of Directus: it can only reach the addresses named in package.json, and sleep. */

const API = 'https://api.imagera.ai/v1';
const BUSY = [408, 425, 429, 500, 502, 503, 504];
const ENDED = ['COMPLETED', 'FAILED', 'CANCELLED'];
const HINTS = {
  unauthorized: 'Check the API key. You make keys at https://platform.imagera.ai/keys',
  insufficient_balance: 'Add funds at https://platform.imagera.ai/billing',
  insufficient_credits: 'Add funds at https://platform.imagera.ai/billing',
};

/** The sandbox hands over a failed request as an Error, and turns its answer into text. */
function answerOf(error) {
  try {
    const { status, data, headers } = JSON.parse(error.response);
    return { status, problem: typeof data === 'object' && data ? data : {}, after: Number(headers?.['retry-after']) };
  } catch {
    return { status: Number(/status code (\d+)/.exec(error.message)?.[1]) || undefined, problem: {} };
  }
}

function explain({ status, problem }, error) {
  const lines = (problem.errors ?? []).map(({ path, message }) => (path ? `${path.replace(/^\//, '')}: ${message}` : message));
  const said = problem.detail ?? problem.message ?? problem.title ?? (status ? `Imagera answered with status ${status}` : `Imagera cannot be reached: ${error.message}`);
  return [said, ...lines, HINTS[problem.code]].filter(Boolean).join('\n');
}

/** Tries again while the API is busy or cannot be reached. */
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
      const answer = answerOf(error);
      const { status, problem, after } = answer;
      const canHelp = problem.retryable !== false && (!status || BUSY.includes(status) || problem.code === 'idempotency_conflict');
      const wait = after > 0 ? after * 1000 : pause;
      if (!canHelp || Date.now() + wait > until) throw new Error(explain(answer, error));
      await sleep(wait);
    }
  }
}

async function finish(id, { key, minutes, until }) {
  const path = `/queue/requests/${encodeURIComponent(id)}`;
  for (let pause = 1500; ; pause = Math.min(pause * 1.25, 10_000)) {
    const state = await call(`${path}/status`, { key, until });
    if (state.status === 'COMPLETED') return { ...await call(path, { key }), cost: state.cost?.usd ?? null };
    if (ENDED.includes(state.status)) throw new Error(`${state.error?.message ?? `The run ended as ${state.status}.`}\nRequest: ${id}`);
    if (Date.now() + pause > until) {
      throw new Error(`Still running after ${minutes} minutes. The run goes on without this step, you find it at https://platform.imagera.ai/requests\nRequest: ${id}`);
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
    let said = error.message;
    try { said = JSON.parse(error.response).data.errors[0].message; } catch { /* No answer from Directus. */ }
    throw new Error(`The file is ready, but this project did not take it: ${said}\nCheck the project address, and whether the access token may create and read files. The file: ${url}`);
  }
}

async function run(options) {
  const { key, model, save, project, token, folder } = options;
  if (!key) throw new Error(`The API key is missing. ${HINTS.unauthorized}`);
  if (!model) throw new Error('Choose a model first.');
  if (save && !(project && token)) throw new Error('To keep the files, this step needs the address of the project and an access token.');
  const minutes = Number(options.minutes) || 10;
  const until = Date.now() + minutes * 60_000;
  const name = encodeURIComponent(model);

  const { input_schema: schema } = await call(`/models/${name}`, { key });
  const input = toInput(options, schema);
  const most = Number(options.limit);
  if (most > 0) {
    const { usd } = await call(`/estimate/${name}`, { key, method: 'POST', body: input });
    if (usd > most) throw new Error(`This run would cost $${usd}, and the step may spend $${most} at most. Nothing was charged.`);
  }

  // If the answer gets lost, the second try with the same key returns the first run, and it is charged once.
  const once = `directus-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const { request_id: id } = await call(`/queue/${name}`, { key, method: 'POST', body: input, headers: { 'Idempotency-Key': once }, until });
  const result = await finish(id, { key, minutes, until });

  const urls = ['images', 'videos', 'audio', 'files'].flatMap((kind) => result[kind] ?? []).map(({ url }) => url);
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
