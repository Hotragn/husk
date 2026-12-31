// The rules of the game, with no page in sight, so they can be tested alone.

export const ANIMALS = [
  'whale', 'crab', 'octopus', 'turtle', 'jellyfish', 'clownfish',
];

export function deal(random = Math.random) {
  const cards = [...ANIMALS, ...ANIMALS];
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return { cards, up: [], found: [], turns: 0 };
}

// Turns card i over. A card that can't be turned changes nothing.
export function turn(game, i) {
  // Two that didn't match go back as soon as a third is picked.
  const up = game.up.length === 2 ? [] : game.up;
  if (up.includes(i) || game.found.includes(i)) return game;
  if (up.length === 0) return { ...game, up: [i] };

  const turns = game.turns + 1;
  const pair = [up[0], i];
  return game.cards[up[0]] === game.cards[i]
    ? { ...game, turns, up: [], found: [...game.found, ...pair] }
    : { ...game, turns, up: pair };
}

export const turnBack = (game) => ({ ...game, up: [] });

export const isOver = (game) => game.found.length === game.cards.length;
