import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANIMALS, deal, isOver, turn, turnBack } from './game.js';

const where = (game, animal) =>
  game.cards.flatMap((card, i) => (card === animal ? [i] : []));

test('every animal is dealt twice', () => {
  const game = deal();
  assert.equal(game.cards.length, 12);
  for (const animal of ANIMALS) assert.equal(where(game, animal).length, 2);
});

test('the cards are not always in the same order', () => {
  const orders = new Set(Array.from({ length: 20 }, () => deal().cards.join()));
  assert.ok(orders.size > 1);
});

test('two crabs stay up', () => {
  const game = deal();
  const [a, b] = where(game, 'crab');
  const after = turn(turn(game, a), b);
  assert.deepEqual(after.found, [a, b]);
  assert.deepEqual(after.up, []);
});

test('a crab and a whale go back', () => {
  const game = deal();
  const [crab] = where(game, 'crab');
  const [whale] = where(game, 'whale');
  const after = turn(turn(game, crab), whale);
  assert.deepEqual(after.up, [crab, whale]);
  assert.deepEqual(after.found, []);
  assert.deepEqual(turnBack(after).up, []);
});

test('picking a third card puts the first two back', () => {
  const game = deal();
  const [crab] = where(game, 'crab');
  const [whale] = where(game, 'whale');
  const [turtle] = where(game, 'turtle');
  const after = [crab, whale, turtle].reduce(turn, game);
  assert.deepEqual(after.up, [turtle]);
  assert.equal(after.turns, 1);
});

test('the same card twice is not a pair', () => {
  const once = turn(deal(), 5);
  assert.equal(turn(once, 5), once);
});

test('finding all six pairs ends the game', () => {
  const start = deal();
  const picks = ANIMALS.flatMap((animal) => where(start, animal));
  const end = picks.reduce(turn, start);
  assert.ok(isOver(end));
  assert.equal(end.turns, 6);
});
