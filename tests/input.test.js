import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findWrong, toInput } from '../src/input.js';

const properties = {
  prompt: { type: 'string' },
  size: { type: 'string', enum: ['1K', '2K'] },
  duration: { type: 'integer', enum: [3, 5] },
  strength: { type: 'number' },
  audio: { type: 'boolean' },
  image_urls: { type: 'array', items: { type: 'string' } },
  shots: { type: 'array', items: { type: 'object' } },
  words: { type: 'array', items: { type: 'string' } },
};
const input = (options) => toInput(options, { properties });

test('only settings of the model go out, and none that is empty', () => {
  assert.deepEqual(input({ key: 'secret', input_prompt: 'A cat', input_size: null, input_voice: 'Talia', input_words: '' }), { prompt: 'A cat' });
});

test('values from the form become the types the model wants', () => {
  assert.deepEqual(input({ input_duration: '5', input_strength: '0', input_audio: 'false' }), { duration: 5, strength: 0, audio: false });
  assert.deepEqual(input({ input_audio: 'true', input_prompt: 2027 }), { audio: true, prompt: '2027' });
});

test('a value that is not among the choices goes out as it is, so that the answer can name it', () => {
  assert.deepEqual(input({ input_size: '9K' }), { size: '9K' });
});

test('lists: one a line, commas inside an address stay', () => {
  const [one, two] = ['https://a.example/1.jpg?x=1,2', 'https://a.example/2.jpg'];
  for (const text of [`${one}\n${two}\n`, `${one}, ${two}`, [one, two], JSON.stringify([one, two])]) {
    assert.deepEqual(input({ input_image_urls: text }), { image_urls: [one, two] });
  }
  assert.deepEqual(input({ input_words: 'red, green\nblue' }), { words: ['red', 'green', 'blue'] });
  assert.deepEqual(input({ input_shots: '[{"prompt":"A"}]' }), { shots: [{ prompt: 'A' }] });
});

test('settings as JSON, as text or as an object', () => {
  assert.deepEqual(input({ input: { prompt: 'A', duration: '3' } }), { prompt: 'A', duration: 3 });
  assert.deepEqual(input({ input: '{"prompt":"A"}', input_size: '2K' }), { prompt: 'A', size: '2K' });
  assert.deepEqual(input({ input: '' }), {});
});

test('what is wrong is named, one line for each setting', () => {
  const schema = {
    required: ['prompt', 'image_urls'],
    properties: {
      prompt: { type: 'string', minLength: 5, maxLength: 10 },
      image_urls: { type: 'array', minItems: 1, maxItems: 2 },
      size: { enum: ['1K', '2K'] },
      voice: { enum: ['Talia'], 'x-acceptedAliases': { Sarah: 'Talia' } },
      seed: { type: 'integer', minimum: 0, maximum: 9 },
    },
  };
  const good = { prompt: 'A cat', image_urls: ['a', 'b'], size: '2k', voice: 'Sarah', seed: 0 };
  assert.deepEqual(findWrong(good, schema), []);
  assert.deepEqual(findWrong({ size: '9K' }, schema), ['prompt: is missing', 'image_urls: is missing', 'size: 9K is not offered. Choose from 1K, 2K']);
  assert.deepEqual(findWrong({ ...good, prompt: 'Cat', image_urls: ['a', 'b', 'c'], seed: 10 }, schema), [
    'prompt: needs at least 5 letters', 'image_urls: has 3 entries, the model takes 2', 'seed: 10 is too high, it ends at 9',
  ]);
  assert.deepEqual(findWrong({ ...good, prompt: 'A very long cat', seed: -1 }, schema), ['prompt: has 15 letters, the model takes 10', 'seed: -1 is too low, it starts at 0']);
  assert.deepEqual(findWrong({ ...good, seed: Number('x') }, schema), ['seed: has to be a number']);
  assert.deepEqual(findWrong({ ...good, seed: 1.5 }, schema), ['seed: 1.5 has to be a whole number']);
});
