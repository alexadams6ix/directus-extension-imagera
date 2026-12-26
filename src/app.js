import { shallowRef } from 'vue';
import { PREFIX } from './input.js';

/** This half draws the form of the step. Models, their settings and prices are read from the public list of the API. */

const API = 'https://api.imagera.ai/v1';
const KINDS = { image: 'Picture', video: 'Video', audio: 'Voice, music or sound', model3d: '3D model' };
/** The content filter stays on, so its switches are not offered. */
const FILTERS = ['enable_safety_checker', 'nsfw_checker', 'safety_tolerance'];
const FIRST = ['prompt', 'text', 'image_urls', 'aspect_ratio', 'size', 'resolution', 'duration'];
const SPELLED = { url: 'URL', urls: 'URLs', id: 'ID', fps: 'FPS', bpm: 'BPM', '3d': '3D' };

const answers = shallowRef({});
const asked = {};

async function fetchAll(path) {
  const rows = [];
  for (let cursor = ''; ;) {
    const response = await fetch(API + path + cursor);
    if (!response.ok) throw new Error(`Imagera answered with status ${response.status}`);
    const answer = await response.json();
    if (!Array.isArray(answer.data)) return answer;
    rows.push(...answer.data);
    if (!answer.next_cursor) return rows;
    cursor = `&cursor=${encodeURIComponent(answer.next_cursor)}`;
  }
}

/** Undefined at first. Directus draws the form again as soon as the answer is there. */
function read(path) {
  if (!asked[path]) {
    asked[path] = true;
    fetchAll(path).then(
      (answer) => { answers.value = { ...answers.value, [path]: answer }; },
      () => { asked[path] = false; },
    );
  }
  return answers.value[path];
}

const field = (name, label, { type = 'string', preset, ...meta } = {}) => ({
  field: name,
  name: label,
  type,
  meta: { interface: 'input', width: 'full', ...meta },
  ...(preset !== undefined && { schema: { default_value: preset } }),
});

const dropdown = (choices, options) => ({ interface: 'select-dropdown', options: { choices, ...options } });

function price({ pricing }) {
  const least = pricing?.usd?.min;
  return least ? ` From $${least} a run.` : '';
}

const show = (value) => (value === true ? 'Yes' : value === false ? 'No' : String(value));

/** One setting of a model. Each can also take a value from the flow, such as {{ $trigger.payload.title }}. */
function settingField(name, rule, required) {
  const words = name.split('_').map((word) => SPELLED[word] ?? word).join(' ');
  const label = words[0].toUpperCase() + words.slice(1);
  const types = [rule.type].flat();
  const preset = rule.default ?? '';
  const placeholder = preset === '' || typeof preset === 'object' ? undefined : `Default: ${show(preset)}`;
  const shared = { required, note: rule.description };
  const choices = rule.enum?.filter((value) => value !== '') ?? (types.includes('boolean') ? [true, false] : null);

  if (choices) {
    const rows = choices.map((value) => ({ text: show(value), value: String(value) }));
    return field(PREFIX + name, label, { ...shared, width: 'half', ...dropdown(rows, { placeholder, allowOther: true, allowNone: !required }) });
  }
  if (types.includes('array')) {
    const line = rule.items?.type === 'object' ? 'A list as JSON' : /url/.test(name) ? 'https://… One address a line' : 'One a line';
    return field(PREFIX + name, label, { ...shared, interface: 'input-multiline', options: { placeholder: line } });
  }
  if (types.includes('integer') || types.includes('number') || rule.maxLength < 200) {
    return field(PREFIX + name, label, { ...shared, width: 'half', options: { placeholder } });
  }
  if (rule.format === 'uri') return field(PREFIX + name, label, { ...shared, options: { placeholder: 'https://…' } });
  return field(PREFIX + name, label, { ...shared, interface: 'input-multiline', options: { placeholder } });
}

function settingFields({ properties, required = [] }) {
  const rank = (name) => (required.includes(name) ? 0 : 100) + (FIRST.includes(name) ? FIRST.indexOf(name) : 50);
  return Object.keys(properties)
    .filter((name) => !FILTERS.includes(name))
    .sort((a, b) => rank(a) - rank(b))
    .map((name) => settingField(name, properties[name], required.includes(name)));
}

function options({ kind = 'image', model, save }) {
  // Some models need an agreement that is signed on imagera.ai first.
  const models = (read(`/models?output_type=${kind}&limit=100`) ?? []).filter(({ description }) => !/18 or older/.test(description));
  const chosen = models.find(({ id }) => id === model);
  const choices = models.map(({ id, name }) => ({ text: name, value: id }));
  // Directus empties a dropdown when its value is not among the choices. A value from the flow has to stay.
  if (model?.includes('{{')) choices.push({ text: model, value: model });
  const schema = chosen && read(`/models/${encodeURIComponent(model)}`)?.input_schema;

  return [
    field('kind', 'What to make', {
      preset: 'image', width: 'half', ...dropdown(Object.entries(KINDS).map(([value, text]) => ({ text, value }))),
    }),
    field('model', 'Model', {
      required: true, width: 'half', ...dropdown(choices, { placeholder: models.length ? 'Choose a model' : 'Loading …', allowOther: true }),
      note: chosen ? `${chosen.description}.${price(chosen)}` : '[All models with examples](https://platform.imagera.ai/models)',
    }),
    ...(schema ? settingFields(schema) : []),
    ...(model && !chosen ? [field('input', 'Settings of the model', {
      type: 'json', interface: 'input-code', options: { language: 'json', template: '{\n  "prompt": ""\n}' },
    })] : []),
    field('key', 'API key', {
      required: true, options: { masked: true, placeholder: 'ima_sk_…' },
      note: 'Make one at [platform.imagera.ai/keys](https://platform.imagera.ai/keys). A key of the type "Test" costs nothing and returns a sample file.',
    }),
    field('limit', 'Spend at most, in dollars', {
      width: 'half', options: { placeholder: 'No limit' }, note: 'Asks for the price first, and stops if the run would cost more.',
    }),
    field('minutes', 'Wait at most, in minutes', { width: 'half', options: { placeholder: 'Default: 10' } }),
    field('save', 'Files', {
      type: 'boolean', preset: false, interface: 'boolean', options: { label: 'Keep them in this project' },
      note: 'Off: the step returns links to the files.',
    }),
    ...(save ? [
      field('project', 'Address of this project', {
        required: true, width: 'half', preset: location.href.split('/admin')[0], note: 'It has to start with https.',
      }),
      field('token', 'Access token', {
        required: true, width: 'half', options: { masked: true }, note: 'The static token of a user who may create and read files.',
      }),
      field('folder', 'Folder', { type: 'uuid', width: 'half', interface: 'system-folder' }),
      field('title', 'Title', { width: 'half', options: { placeholder: 'Default: the prompt' } }),
    ] : []),
  ];
}

export default {
  id: 'imagera',
  name: 'Imagera',
  icon: 'auto_awesome',
  description: 'Make a picture, video, voice or song with AI.',
  overview: ({ model, [`${PREFIX}prompt`]: prompt, [`${PREFIX}text`]: text }) => [
    { label: 'Model', text: model ?? 'None yet' },
    ...(prompt || text ? [{ label: prompt ? 'Prompt' : 'Text', text: prompt || text }] : []),
  ],
  options,
};
