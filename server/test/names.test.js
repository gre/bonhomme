import { test, expect } from 'vitest';
import { validName, nameOr } from '../src/names.js';
import { parseRoom } from '../../game/src/backend/protocol.js';

test('names: cleaned, in capitals, accents folded', () => {
  expect(validName('  zoé ')).toBe('ZOE');
  expect(validName('Hélène')).toBe('HELENE');
  expect(validName('mr  carrot!!')).toBe('MR CARROT');
  expect(validName('z')).toBe('Z');
  expect(validName('!!')).toBe(null);
  expect(validName('SS')).toBe(null);
  expect(validName('a very long name indeed')).toBe('A VERY LONG');
  expect(nameOr('')).toBe('BONHOMME');
});

test('names: refused words, not the words that contain them', () => {
  for (const n of ['COMPUTER', 'UNIQUE', 'TECHNIQUE', 'GRAPE', 'THERAPEUTE', 'PEACOCK', 'DICKENS', 'JOE BITES', 'SNOWBALL']) expect(validName(n)).toBe(n);
  for (const n of ['FUCKER', 'f u c k', 'BIG DICK', 'SALE PUTE', 'ENCULE', 'NAZI SNOW']) expect(validName(n)).toBe(null);
});

test('room names: one name per shard', () => {
  expect(parseRoom('2026121305-0')).toEqual({ key: '2026121305', shard: 0, code: null });
  expect(parseRoom('2026121305-12')).toEqual({ key: '2026121305', shard: 12, code: null });
  expect(parseRoom('2026121305-01')).toBe(null);
  expect(parseRoom('2026121305-p-K7QXM')).toEqual({ key: '2026121305', shard: null, code: 'K7QXM' });
  expect(parseRoom('2026121305-p-K7QX0')).toBe(null);
});
