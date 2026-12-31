// Six animals, drawn by hand in a 120 by 100 box.

const INK = '#1c2f3d';
const PAPER = '#fffaf0';

const eye = (x, y, r = 6) => `
  <circle cx="${x}" cy="${y}" r="${r}" fill="${PAPER}"/>
  <circle cx="${x + r * 0.15}" cy="${y + r * 0.1}" r="${r * 0.55}" fill="${INK}"/>
  <circle cx="${x + r * 0.35}" cy="${y - r * 0.2}" r="${r * 0.18}" fill="${PAPER}"/>`;

const smile = (x, y, w = 7) => `
  <path d="M${x - w} ${y}q${w} ${w * 0.9} ${w * 2} 0" fill="none"
    stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`;

// Draws something on the left, and the same thing again on the right.
const both = (art) => `${art}<g transform="matrix(-1 0 0 1 120 0)">${art}</g>`;

export const ART = {
  whale: {
    many: 'whales',
    panel: '#f6b9a8',
    art: `
      <path d="M41 25c0-8-5-12-12-11M41 25c0-8 5-12 12-11" fill="none"
        stroke="${PAPER}" stroke-width="4" stroke-linecap="round"/>
      <path d="M10 62c0-21 15-34 36-34 20 0 30 12 40 20 6 4 11-1 11-9-8-1-14-8-14-18
        8 0 15 4 18 11 2-7 8-12 16-13 1 10-4 18-11 21 1 24-17 46-54 46-26 0-42-9-42-24z"
        fill="#3f6ea5"/>
      <path d="M12 69c12 8 38 10 63 3-6 9-15 14-24 14-23 0-36-7-39-17z" fill="#dcebf2"/>
      <path d="M26 77l1 6M37 79l1 6M48 79v6M59 77l-1 6" stroke="#a9c4d6"
        stroke-width="2.4" stroke-linecap="round"/>
      <path d="M53 61c2 12 11 18 21 16 0-10-8-18-19-19z" fill="#2c5384"/>
      ${eye(31, 55, 5.5)}
      <path d="M13 64c5 3 10 4 15 3" fill="none" stroke="${INK}" stroke-width="2.4"
        stroke-linecap="round"/>`,
  },

  crab: {
    many: 'crabs',
    panel: '#bfe0d6',
    art: `
      ${both(`
        <path d="M38 66L22 62l-7 10M38 73l-16 1-6 10M43 80l-12 4-4 9" fill="none"
          stroke="#b23423" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M38 58c-9-3-15-10-15-20" fill="none" stroke="#dd4a33" stroke-width="7"
          stroke-linecap="round"/>
        <path d="M22 41C9 40 5 25 14 13c1 7 4 11 8 12 2-5 6-9 12-10 6 12 1 26-12 26z"
          fill="#dd4a33"/>
        <path d="M51 48l-2-12" stroke="#dd4a33" stroke-width="5"/>`)}
      <ellipse cx="60" cy="65" rx="30" ry="21" fill="#dd4a33"/>
      <path d="M36 58c4-8 14-12 24-12" fill="none" stroke="#f08a70" stroke-width="4"
        stroke-linecap="round"/>
      <circle cx="42" cy="70" r="3.4" fill="#f08a70"/>
      <circle cx="78" cy="70" r="3.4" fill="#f08a70"/>
      ${eye(48, 32, 7)}${eye(72, 32, 7)}
      ${smile(60, 67)}`,
  },

  octopus: {
    many: 'octopuses',
    panel: '#f4dfa8',
    art: `
      ${both(`
        <path d="M42 50C32 60 22 54 14 61c-7 6-3 15 4 14M46 56c-6 16-18 14-23 23-3 7 3 13 9 9
          M53 58c0 14-8 18-9 28-1 6 6 8 9 4" fill="none" stroke="#7d55a6" stroke-width="9"
          stroke-linecap="round" stroke-linejoin="round"/>`)}
      <path d="M32 42c0-20 11-32 28-32s28 12 28 32c0 14-8 22-28 22S32 56 32 42z" fill="#7d55a6"/>
      <circle cx="45" cy="22" r="3.4" fill="#a98bcb"/>
      <circle cx="54" cy="16.500" r="2.200" fill="#a98bcb"/>
      <circle cx="75" cy="22" r="2.800" fill="#a98bcb"/>
      ${eye(49, 39, 7.5)}${eye(71, 39, 7.5)}
      ${smile(60, 52, 6)}`,
  },

  turtle: {
    many: 'turtles',
    panel: '#f5c4c9',
    art: `
      <g transform="translate(7 5) scale(.88) rotate(-24 60 52)">
        <circle cx="60" cy="17" r="10.500" fill="#7aa95c"/>
        ${both(`
          <path d="M44 36C30 22 13 24 6 42c11 0 20 9 34 10z" fill="#7aa95c"/>
          <path d="M43 70c-9 5-15 14-13 24 10-1 19-8 23-17z" fill="#7aa95c"/>`)}
        <path d="M56 78h8l-4 13z" fill="#7aa95c"/>
        <ellipse cx="60" cy="53" rx="27" ry="29" fill="#3f7350"/>
        <path d="M60 37l12 7v17l-12 7-12-7V44z" fill="#a9c46c"/>
        <path d="M60 28v9M72 44l9-5M72 61l9 5M60 68v10M48 61l-9 5M48 44l-9-5"
          stroke="#a9c46c" stroke-width="3" stroke-linecap="round"/>
        ${eye(55.500, 13.500, 3.400)}${eye(64.500, 13.500, 3.400)}
      </g>`,
  },

  jellyfish: {
    many: 'jellyfish',
    panel: '#22405c',
    art: `
      ${both(`
        <path d="M38 50c-7 9 6 15-1 24-4 6-2 12 1 17" fill="none" stroke="#e87a9d"
          stroke-width="4" stroke-linecap="round"/>
        <path d="M52 50c-7 11 8 16 1 27-3 5-2 10 0 14" fill="none" stroke="#fcc6d4"
          stroke-width="6.500" stroke-linecap="round"/>`)}
      <path d="M28 46c0-22 13-37 32-37s32 15 32 37c-3 6-8 6-11 1-3 5-8 5-11 0-2 5-7 6-10 0
        -3 6-8 5-10 0-3 5-8 5-11 0-3 5-8 5-11-1z" fill="#f79ab5"/>
      <path d="M37 32c2-8 8-14 16-16" fill="none" stroke="#fcc6d4" stroke-width="4.500"
        stroke-linecap="round"/>
      ${eye(50, 34, 5.500)}${eye(70, 34, 5.500)}
      ${smile(60, 40, 4.500)}`,
  },

  clownfish: {
    many: 'clownfish',
    panel: '#86c5d3',
    art: `
      <defs><clipPath id="fish"><path d="M10 52c9-22 34-29 55-24 15 4 24 14 28 24
        -4 10-13 20-28 24-21 5-46-2-55-24z"/></clipPath></defs>
      <path d="M42 32c8-15 28-17 38 3z" fill="#f0802c" stroke="${INK}" stroke-width="3"
        stroke-linejoin="round"/>
      <path d="M48 73c3 12 18 14 26-1z" fill="#f0802c" stroke="${INK}" stroke-width="3"
        stroke-linejoin="round"/>
      <path d="M88 52c6-11 15-16 25-16-3 10-3 22 0 32-10 0-19-5-25-16z" fill="#f0802c"
        stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>
      <g clip-path="url(#fish)">
        <path d="M0 0h120v100H0z" fill="#f0802c"/>
        <path d="M39 18c8 20 8 48 0 68M69 18c6 20 6 48 0 68M95 30v44" fill="none"
          stroke="${INK}" stroke-width="16"/>
        <path d="M39 18c8 20 8 48 0 68M69 18c6 20 6 48 0 68M95 30v44" fill="none"
          stroke="${PAPER}" stroke-width="10"/>
      </g>
      <path d="M54 52c5-7 14-6 17 1-4 7-13 7-17-1z" fill="#d9661a"/>
      ${eye(27, 46, 6)}
      <path d="M12 57c4 3 8 3 11 1" fill="none" stroke="${INK}" stroke-width="2.4"
        stroke-linecap="round"/>`,
  },
};
