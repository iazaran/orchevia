import { expect, it } from 'vitest';
import { readExpression } from './n8n-words';

it.each([
  ['$json.title', { path: 'title' }],
  ['$input.item.json["a"].b[0]', { path: 'a.b[0]' }],
  ['$("Get").item.json.id', { node: 'Get', path: 'id' }],
  ['$node["Get"].json.id', { node: 'Get', path: 'id' }],
  // One item of the list, whichever item it is that n8n is at.
  ['$input.first().json.title', { path: 'title', only: 'first' }],
  ['$input.last().json.title', { path: 'title', only: 'last' }],
  ['$("Get").first().json.id', { node: 'Get', path: 'id', only: 'first' }],
  ['$json.toJsonString()', { path: '' }],
  ['JSON.stringify($json)', { path: '' }],
  // Only the spaces between the fields are other ones.
  ['JSON.stringify($json, null, 2)', { path: '' }],
  ["JSON.stringify( $json , undefined , '  ' )", { path: '' }],
  ['JSON.stringify($json, null, "\\t")', { path: '' }],
  // Fewer fields, or other values.
  ['JSON.stringify($json, ["id"])', null],
  ['JSON.stringify($json, ["id", "name"], 2)', null],
  ['JSON.stringify($json, keep, 2)', null],
  ['JSON.stringify($json, null, "id")', null],
  ['JSON.stringify($json, null, 2, 3)', null],
  ['JSON.stringify($json.body)', null],
  // Not a value in n8n, or more than reading.
  ['$("Get").json.id', null],
  ['$node["Get"].first().json.id', null],
  ['$json.title.trim()', null],
  ['$json', null],
])('reads %s only as what it is', (text, value) => {
  expect(readExpression(text)).toEqual(value);
});
