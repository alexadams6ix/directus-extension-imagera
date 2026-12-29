// The world around Directus in the tests, on one server with three names: api.imagera.ai answers like the real API but costs
// nothing, media.test holds the finished files, and directus.test is the public address of the project under test.
// A sign in the prompt decides what happens: [slow] never ends, [fail] fails, [busy] has no free place at first, [backup]
// can cost more than its price, [lost] starts the run but its first answer never arrives.
import { readFileSync } from 'node:fs';
import { createServer as createPlainServer, request as ask } from 'node:http';
import { createServer } from 'node:https';

const KEY = process.env.IMAGERA_API_KEY;
const MODELS = JSON.parse(readFileSync(new URL('./models.json', import.meta.url)));
const PNG = readFileSync(new URL('../pictures/icon.png', import.meta.url));

let calls = [];
let runs = [];

function check(schema, body) {
  const wrong = [];
  for (const name of schema.required) if (body[name] === undefined) wrong.push({ path: `/${name}`, message: 'is required' });
  for (const [name, value] of Object.entries(body)) {
    const rule = schema.properties[name];
    if (!rule) wrong.push({ path: `/${name}`, message: 'is not an input of this model' });
    else if (rule.enum ? !rule.enum.includes(value) : rule.type === 'array' ? !Array.isArray(value) : rule.type === 'integer' || rule.type === 'number' ? typeof value !== 'number' : typeof value !== rule.type) {
      wrong.push({ path: `/${name}`, message: 'does not fit' });
    }
  }
  return wrong;
}

function api(request, response, path, body) {
  const send = (status, data, headers = {}) => {
    response.writeHead(status, { 'content-type': status < 400 ? 'application/json' : 'application/problem+json', ...headers });
    response.end(JSON.stringify(data));
  };
  const problem = (status, code, detail, more = {}, headers = {}) => send(status, { title: code, status, detail, code, ...more }, headers);

  if (request.headers.authorization !== `Bearer ${KEY}`) return problem(401, 'unauthorized', 'The API key is missing or wrong.');
  const model = MODELS.find(({ id }) => path.endsWith(`/${id}`));
  if (request.method === 'GET' && model) return send(200, model);

  if (model) {
    const errors = check(model.input_schema, body);
    if (errors.length) return problem(422, 'invalid_request', 'The input does not fit the model.', { errors });
    if (path.startsWith('/v1/estimate/')) return send(200, { model: model.id, usd: 0.056, currency: 'usd', credits: 25, ...(body.prompt?.includes('[backup]') && { held_usd: 0.08 }) });
    const text = String(body.prompt ?? body.text);
    if (text.includes('[busy]') && calls.filter((call) => call.body?.prompt === body.prompt).length === 1) {
      return problem(429, 'concurrency_limit_reached', 'Too many runs at once.', {}, { 'retry-after': '1' });
    }
    const key = request.headers['idempotency-key'];
    const known = runs.find((run) => run.key === key);
    if (known) return send(202, { request_id: known.id }, { 'idempotency-replayed': 'true' });
    runs.push({ id: `req_${runs.length + 1}`, key, text, model, looks: 0 });
    if (text.includes('[lost]')) return request.socket.destroy();
    return send(202, { request_id: runs.at(-1).id });
  }

  const [, id, isStatus] = /^\/v1\/queue\/requests\/([^/]+)(\/status)?$/.exec(path) ?? [];
  const run = runs.find((entry) => entry.id === id);
  if (!run) return problem(404, 'not_found', 'There is nothing here.');
  if (!isStatus) {
    const list = { image: 'images', video: 'videos', audio: 'audio' }[run.model.output_type];
    return send(200, { request_id: id, [list]: [1, 2].map((n) => ({ url: `https://media.test/${id}-${n}.png?signature=abc` })), ...(run.text.includes('[last frame]') && { extras: { last_frame: { url: `https://media.test/${id}-last.png?signature=abc` } } }) });
  }
  run.looks += 1;
  if (run.text.includes('[slow]') || run.looks < 2) return send(200, { status: 'IN_PROGRESS' });
  if (run.text.includes('[fail]')) return send(200, { status: 'FAILED', error: { message: 'The model could not finish.' } });
  return send(200, { status: 'COMPLETED', cost: { usd: 0.056 } });
}

const server = createServer({ key: readFileSync('/cert/key.pem'), cert: readFileSync('/cert/cert.pem') }, async (request, response) => {
  const host = request.headers.host.split(':')[0];
  if (host === 'media.test') {
    response.writeHead(200, { 'content-type': 'image/png' });
    return response.end(PNG);
  }
  if (host === 'directus.test') {
    const onward = ask({ host: 'directus', port: 8055, path: request.url, method: request.method, headers: request.headers }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    return request.pipe(onward);
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
  const path = request.url.split('?')[0];
  calls.push({ method: request.method, path, body, agent: request.headers['user-agent'] });
  return api(request, response, path, body);
});
server.listen(443);

/** For the test itself: what has been asked so far, and a clean start. */
createPlainServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ calls, runs: runs.map(({ model, ...run }) => run) }));
  if (request.method === 'DELETE') {
    calls = [];
    runs = [];
  }
}).listen(8080);
