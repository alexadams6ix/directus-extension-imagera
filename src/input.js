/** The settings of a model stand among the options of the step. This keeps them apart from the step's own. */
export const PREFIX = 'input_';

const isEmpty = (value) => value === undefined || value === null || value === '';

/** One line for each entry. An address may hold a comma, so commas only separate where no address stands. */
function toList(value) {
  if (Array.isArray(value)) return value;
  const text = String(value).trim();
  if (text.startsWith('[')) {
    try {
      return JSON.parse(text);
    } catch { /* Not JSON after all. */ }
  }
  return text.split(/https?:\/\//.test(text) ? /\s*\n\s*|\s*,\s*(?=https?:\/\/)/ : /\s*[\n,]\s*/).filter(Boolean);
}

function toValue(value, { type, enum: choices }) {
  const types = [type].flat();
  if (types.includes('array')) return toList(value);
  if (choices) return choices.find((choice) => String(choice) === String(value)) ?? value;
  if (types.includes('boolean')) return value === true || value === 'true';
  if (types.includes('integer') || types.includes('number')) return Number(value);
  return String(value);
}

/**
 * What the model gets: its own settings only. A step can still hold those of a model that was chosen before, and the API
 * refuses settings that a model does not have. Empty ones are left out, so the model takes its default.
 */
export function toInput(options, { properties }) {
  const given = typeof options.input === 'string' ? JSON.parse(options.input || '{}') : { ...options.input };
  for (const [name, value] of Object.entries(options)) if (name.startsWith(PREFIX)) given[name.slice(PREFIX.length)] = value;
  return Object.fromEntries(Object.entries(given)
    .filter(([name, value]) => name in properties && !isEmpty(value))
    .map(([name, value]) => [name, toValue(value, properties[name])])
    .filter(([, value]) => !Array.isArray(value) || value.length));
}
