import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toInput } from '../src/input.js';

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
