// The office map: floor plan, furniture, seats, walkable grid and all static drawing.
(() => {
'use strict';

const T = 16;          // tile size in pixels
const MAP_W = 24;
const MAP_H = 14;

// ----- floor plan (compact, so everything is drawn big) -----
//  x 1..11  : work room (wood)            x 12 : wall with a doorway at y 7..9
//  x 13..22 : lounge (y 2..7, carpet) and kitchen (y 8..12, tiles)
//  entrance door in the bottom wall at x 9..10
const DOOR = [{ x: 9, y: 13 }, { x: 10, y: 13 }];
const SPAWN = { x: 9, y: 13 };
const FREE_AREA = { x0: 13, x1: 22, y0: 6, y1: 11 }; // where idle agents may stand when every spot is taken

function floorAt(x, y) {
  if (DOOR.some(d => d.x === x && d.y === y)) return 'door';
  if (x <= 0 || x >= MAP_W - 1 || y <= 1 || y >= MAP_H - 1) return 'wall';
  if (x === 12) return y >= 7 && y <= 9 ? 'wood' : 'wall';
  if (x < 12) return 'wood';
  return y <= 7 ? 'carpet' : 'tile';
}

// ----- furniture -----
const DESK_SPOTS = [[2, 3], [6, 3], [10, 3], [2, 6], [6, 6], [10, 6]]; // desk centre tile (desk is 3 wide)
const TABLE = { x: 3, y: 10, w: 5, h: 2 };                              // meeting table (waiting seats)
const SOFA = { x0: 16, x1: 19, top: 2, bottom: 5 };
const PLANTS = [[13, 2], [22, 2], [1, 12], [11, 12], [22, 7]];

const blocked = new Set();
const key = (x, y) => `${x},${y}`;
const block = (x, y, w = 1, h = 1) => { for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) blocked.add(key(x + i, y + j)); };

// Seats: places a character can sit. dir = direction they face while seated.
const seats = { desk: [], table: [], sofa: [], stool: [] };
// Spots where idle characters like to stand around.
const hangouts = [
  { x: 16, y: 11, dir: 'down', label: 'coffee' },
  { x: 13, y: 11, dir: 'down', label: 'water' },
  { x: 21, y: 11, dir: 'right', label: 'fridge' },
  { x: 4, y: 2, dir: 'up', label: 'window' },
  { x: 8, y: 2, dir: 'up', label: 'window' },
  { x: 21, y: 6, dir: 'up', label: 'lounge' },
  { x: 14, y: 6, dir: 'up', label: 'lounge' },
  { x: 10, y: 9, dir: 'right', label: 'cabinet' },
  { x: 2, y: 9, dir: 'left', label: 'printer' },
];

let deskCount = 0;

function buildLayout(desks) {
  blocked.clear();
  seats.desk = []; seats.table = []; seats.sofa = []; seats.stool = [];
  deskCount = Math.min(desks, DESK_SPOTS.length);

  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) if (floorAt(x, y) === 'wall') blocked.add(key(x, y));

  DESK_SPOTS.slice(0, deskCount).forEach(([dx, dy], i) => {
    block(dx - 1, dy, 3, 1);
    seats.desk.push({ id: `desk-${i}`, x: dx, y: dy + 1, dir: 'up', desk: i });
  });

  block(TABLE.x, TABLE.y, TABLE.w, TABLE.h);
  for (let i = 0; i < TABLE.w; i++) {
    seats.table.push({ id: `table-t${i}`, x: TABLE.x + i, y: TABLE.y - 1, dir: 'down' });
    seats.table.push({ id: `table-b${i}`, x: TABLE.x + i, y: TABLE.y + TABLE.h, dir: 'up' });
  }

  // lounge: two sofas, two armchairs, a coffee table
  for (let x = SOFA.x0; x <= SOFA.x1; x++) {
    seats.sofa.push({ id: `sofa-t${x}`, x, y: SOFA.top, dir: 'down' });
    seats.sofa.push({ id: `sofa-b${x}`, x, y: SOFA.bottom, dir: 'up' });
  }
  for (const y of [3, 4]) {
    seats.sofa.push({ id: `arm-l${y}`, x: SOFA.x0 - 1, y, dir: 'right' });
    seats.sofa.push({ id: `arm-r${y}`, x: SOFA.x1 + 1, y, dir: 'left' });
  }
  block(17, 4, 2, 1); // coffee table

  // kitchen
  block(15, 12, 7, 1);       // counter
  block(22, 11, 1, 2);       // fridge
  block(13, 12);             // water cooler
  block(15, 9); block(20, 9); // bistro tables
  seats.stool.push({ id: 'stool-1', x: 14, y: 9, dir: 'right' }, { id: 'stool-2', x: 16, y: 9, dir: 'left' },
    { id: 'stool-3', x: 19, y: 9, dir: 'right' }, { id: 'stool-4', x: 21, y: 9, dir: 'left' });

  // decor
  for (const [x, y] of PLANTS) block(x, y);
  block(1, 9, 1, 2);   // printer
  block(11, 9, 1, 2);  // filing cabinet
  block(22, 6);        // floor lamp

  // seats are not walk-through, but they are valid destinations
  for (const list of Object.values(seats)) for (const s of list) blocked.add(key(s.x, s.y));
}

function walkable(x, y) {
  return x >= 0 && y >= 0 && x < MAP_W && y < MAP_H && !blocked.has(key(x, y));
}

// Breadth-first search on the tile grid. The goal tile may be a seat (normally blocked).
function findPath(sx, sy, gx, gy) {
  if (sx === gx && sy === gy) return [];
  const start = key(sx, sy), goal = key(gx, gy);
  const prev = new Map([[start, null]]);
  const queue = [[sx, sy]];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (queue.length) {
    const [x, y] = queue.shift();
    for (const [ddx, ddy] of dirs) {
      const nx = x + ddx, ny = y + ddy, k = key(nx, ny);
      if (prev.has(k)) continue;
      if (nx < 0 || ny < 0 || nx >= MAP_W || ny >= MAP_H) continue;
      if (k !== goal && !walkable(nx, ny)) continue;
      prev.set(k, key(x, y));
      if (k === goal) {
        const path = [];
        let c = k;
        while (c !== start) { const [px, py] = c.split(',').map(Number); path.unshift({ x: px, y: py }); c = prev.get(c); }
        return path;
      }
      queue.push([nx, ny]);
    }
  }
  return null;
}

// ======================= drawing =======================
const C = {
  wallTop: '#262840', wallEdge: '#33365a', wallFace: '#4b4f72', wallFaceDark: '#3c4062', base: '#2f3250',
  wood: '#c98a52', woodSeam: '#b37543', woodLight: '#d49a62',
  carpet: '#3b8a86', carpetDot: '#46978f',
  tileA: '#efe3cc', tileB: '#dccaa6',
  deskTop: '#b07a46', deskHi: '#c99260', deskFront: '#7d5230',
  chair: '#4b5ba8', chairBack: '#3c4a8f', chairHi: '#6070c0',
  sofa: '#7e57c2', sofaDark: '#5e3f9e', sofaHi: '#9575cd',
};

function r(ctx, x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(x, y, w, h); }

function drawFloor(ctx) {
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
    const X = x * T, Y = y * T, f = floorAt(x, y);
    if (f === 'wood' || f === 'door') {
      r(ctx, X, Y, T, T, C.wood);
      for (let row = 0; row < 4; row++) {
        r(ctx, X, Y + row * 4 + 3, T, 1, C.woodSeam);
        r(ctx, X, Y + row * 4, T, 1, C.woodLight);
        const seam = ((y * 4 + row) * 7 + x * 5) % T;
        r(ctx, X + seam, Y + row * 4, 1, 3, C.woodSeam);
      }
    } else if (f === 'carpet') {
      r(ctx, X, Y, T, T, C.carpet);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if ((i + j + x + y) % 2 === 0) r(ctx, X + i * 4 + 1, Y + j * 4 + 1, 1, 1, C.carpetDot);
    } else if (f === 'tile') {
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) r(ctx, X + i * 8, Y + j * 8, 8, 8, (i + j) % 2 ? C.tileA : C.tileB);
    }
  }
}

function drawWalls(ctx) {
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
    if (floorAt(x, y) !== 'wall') continue;
    const X = x * T, Y = y * T;
    if (y === 1 && x > 0 && x < MAP_W - 1 && x !== 12) {
      r(ctx, X, Y, T, T, C.wallFace);          // the north wall face you look at
      r(ctx, X, Y + 12, T, 4, C.base);
      r(ctx, X, Y, T, 1, C.wallFaceDark);
    } else {
      r(ctx, X, Y, T, T, C.wallTop);
      r(ctx, X, Y, T, 1, C.wallEdge);
    }
  }
  for (const d of DOOR) { r(ctx, d.x * T, d.y * T, T, T, '#3a2a1e'); r(ctx, d.x * T, d.y * T, T, 2, '#5a4030'); }
  r(ctx, DOOR[0].x * T + 2, 12 * T + 4, 2 * T - 4, 10, '#7a3b2e'); // welcome mat
  r(ctx, DOOR[0].x * T + 4, 12 * T + 6, 2 * T - 8, 6, '#9c4f3d');
  r(ctx, 12 * T, 7 * T, T, 3 * T, C.wood);                         // doorway between the rooms
  r(ctx, 12 * T, 7 * T, T, 1, C.wallEdge); r(ctx, 12 * T, 10 * T - 1, T, 1, C.wallEdge);
}

function drawWindow(ctx, tx, w) {
  const X = tx * T + 2, Y = 2, W = w * T - 4;
  r(ctx, X - 1, Y + 3, W + 2, 22, '#d9e2ec');
  r(ctx, X + 1, Y + 5, W - 2, 18, '#87c3ee');
  r(ctx, X + 1, Y + 17, W - 2, 6, '#a7d6f5');
  r(ctx, X + W / 2 - 1, Y + 5, 2, 18, '#d9e2ec');
  r(ctx, X + 3, Y + 7, 2, 6, 'rgba(255,255,255,0.7)');
  r(ctx, X - 2, Y + 24, W + 4, 2, '#b0bccb');
}

function drawBookshelf(ctx, tx, w) {
  const X = tx * T + 1, W = w * T - 2;
  r(ctx, X, 3, W, 27, '#6d4c41');
  r(ctx, X + 1, 4, W - 2, 25, '#4e342e');
  const colors = ['#e53935', '#1e88e5', '#fdd835', '#43a047', '#8e24aa', '#fb8c00', '#00acc1', '#f06292'];
  for (let shelf = 0; shelf < 3; shelf++) {
    const sy = 5 + shelf * 8;
    let bx = X + 2, i = shelf * 3 + tx;
    while (bx < X + W - 3) {
      const bw = 2 + (i % 2);
      r(ctx, bx, sy + (i % 3 === 0 ? 1 : 0), bw, 6 - (i % 3 === 0 ? 1 : 0), colors[i % colors.length]);
      bx += bw + 1; i++;
    }
    r(ctx, X + 1, sy + 6, W - 2, 2, '#6d4c41');
  }
}

function drawClock(ctx, tx) {
  const cx = tx * T + 8, cy = 13;
  r(ctx, cx - 5, cy - 4, 10, 8, '#f5f5f5'); r(ctx, cx - 4, cy - 5, 8, 10, '#f5f5f5');
  r(ctx, cx - 6, cy - 3, 1, 6, '#c62828'); r(ctx, cx + 5, cy - 3, 1, 6, '#c62828');
  r(ctx, cx - 3, cy - 6, 6, 1, '#c62828'); r(ctx, cx - 3, cy + 5, 6, 1, '#c62828');
  r(ctx, cx, cy - 3, 1, 4, '#333'); r(ctx, cx, cy, 3, 1, '#333');
}

function drawPainting(ctx, tx, w, palette) {
  const X = tx * T + 3, W = w * T - 6;
  r(ctx, X, 5, W, 20, '#c8a35a');
  r(ctx, X + 2, 7, W - 4, 16, palette[0]);
  r(ctx, X + 2, 17, W - 4, 6, palette[1]);
  r(ctx, X + W / 2 - 3, 10, 6, 6, palette[2]);
}

function drawWhiteboard(ctx, tx, w) {
  const X = tx * T + 2, W = w * T - 4;
  r(ctx, X, 4, W, 22, '#90a4ae');
  r(ctx, X + 1, 5, W - 2, 19, '#fafafa');
  r(ctx, X + 4, 9, 10, 1, '#1e88e5'); r(ctx, X + 4, 12, 16, 1, '#1e88e5'); r(ctx, X + 4, 15, 7, 1, '#e53935');
  r(ctx, X + W - 12, 9, 7, 7, '#43a047'); r(ctx, X + W - 11, 10, 5, 5, '#fafafa');
  r(ctx, X + 3, 24, W - 6, 2, '#78909c');
}

function drawPlant(ctx, tx, ty) {
  const X = tx * T, Y = ty * T;
  r(ctx, X + 4, Y + 9, 8, 6, '#b5563a'); r(ctx, X + 3, Y + 8, 10, 2, '#c96a4b');
  const leaf = ['#2e7d32', '#43a047', '#66bb6a'];
  [[7, -4, 2, 12], [3, 0, 3, 8], [10, -1, 3, 9], [5, -6, 2, 6], [9, -7, 2, 7], [1, 3, 3, 4], [12, 2, 3, 5]]
    .forEach(([x, y, w, h], i) => r(ctx, X + x, Y + y, w, h, leaf[i % 3]));
}

function drawDesk(ctx, dx, dy) {
  const X = (dx - 1) * T, Y = dy * T, cx = dx * T + 8;
  r(ctx, X + 1, Y + 2, 46, 10, C.deskTop);
  r(ctx, X + 1, Y + 2, 46, 1, C.deskHi);
  r(ctx, X + 1, Y + 12, 46, 3, C.deskFront);
  r(ctx, X + 2, Y + 15, 2, 1, '#5a3a20'); r(ctx, X + 44, Y + 15, 2, 1, '#5a3a20');
  // big retro monitor (its screen is animated by drawMonitors)
  r(ctx, cx - 2, Y + 2, 4, 3, '#8a8fa3');
  r(ctx, cx - 5, Y + 4, 10, 2, '#8a8fa3');
  r(ctx, cx - 11, Y - 14, 22, 17, '#e4e6ee');
  r(ctx, cx - 11, Y + 2, 22, 1, '#b7bccb');
  r(ctx, cx - 10, Y - 13, 20, 14, '#1b2433');
  r(ctx, cx + 7, Y + 1, 2, 1, '#66bb6a');
  // keyboard, papers, mug, little plant
  r(ctx, cx - 5, Y + 7, 10, 3, '#dfe3ea'); r(ctx, cx - 5, Y + 9, 10, 1, '#b9bfca');
  r(ctx, X + 3, Y + 4, 7, 5, '#f5f5f5'); r(ctx, X + 4, Y + 5, 5, 1, '#9e9e9e'); r(ctx, X + 4, Y + 7, 4, 1, '#9e9e9e');
  r(ctx, X + 38, Y + 5, 4, 5, '#fafafa'); r(ctx, X + 42, Y + 6, 1, 2, '#fafafa'); r(ctx, X + 39, Y + 5, 2, 1, '#6d4c41');
  r(ctx, X + 32, Y + 6, 3, 3, '#b5563a'); r(ctx, X + 31, Y + 3, 2, 3, '#43a047'); r(ctx, X + 34, Y + 2, 2, 4, '#66bb6a');
}

function drawChairSeat(ctx, tx, ty, dir) {
  const X = tx * T, Y = ty * T, cx = X + 8;
  if (dir === 'down') { r(ctx, cx - 6, Y - 2, 12, 6, C.chairBack); r(ctx, cx - 6, Y - 2, 12, 1, C.chairHi); }
  r(ctx, cx - 5, Y + 3, 10, 7, C.chair);
  r(ctx, cx - 1, Y + 10, 2, 3, '#333'); r(ctx, cx - 4, Y + 13, 8, 1, '#333');
}

function drawChairBack(ctx, tx, ty) {
  const cx = tx * T + 8, Y = ty * T;
  r(ctx, cx - 6, Y + 9, 12, 5, C.chairBack); r(ctx, cx - 6, Y + 9, 12, 1, C.chairHi);
}

function drawSofaH(ctx, x0, x1, ty, facing) {
  const X = x0 * T, W = (x1 - x0 + 1) * T, Y = ty * T;
  if (facing === 'down') {
    r(ctx, X - 2, Y - 5, W + 4, 9, C.sofaDark); r(ctx, X - 2, Y - 5, W + 4, 1, C.sofaHi);
    r(ctx, X, Y + 3, W, 10, C.sofa);
    for (let i = 1; i < x1 - x0 + 1; i++) r(ctx, X + i * T, Y + 4, 1, 8, C.sofaDark);
    r(ctx, X - 3, Y - 1, 4, 14, C.sofaDark); r(ctx, X + W - 1, Y - 1, 4, 14, C.sofaDark);
    r(ctx, X + 4, Y - 2, 8, 5, '#ffca28'); r(ctx, X + W - 12, Y - 2, 8, 5, '#4fc3f7'); // cushions
  } else {
    r(ctx, X, Y + 1, W, 9, C.sofa);
    for (let i = 1; i < x1 - x0 + 1; i++) r(ctx, X + i * T, Y + 2, 1, 7, C.sofaDark);
  }
}

function drawSofaHBack(ctx, x0, x1, ty) {
  const X = x0 * T, W = (x1 - x0 + 1) * T, Y = ty * T;
  r(ctx, X - 2, Y + 9, W + 4, 7, C.sofaDark); r(ctx, X - 2, Y + 9, W + 4, 1, C.sofaHi);
  r(ctx, X - 3, Y - 1, 4, 16, C.sofaDark); r(ctx, X + W - 1, Y - 1, 4, 16, C.sofaDark);
}

function drawArmchair(ctx, tx, y0, y1, facing) {
  const X = tx * T, Y = y0 * T, H = (y1 - y0 + 1) * T;
  if (facing === 'right') { r(ctx, X - 1, Y - 2, 6, H + 4, C.sofaDark); r(ctx, X + 4, Y, 11, H, C.sofa); }
  else { r(ctx, X + 11, Y - 2, 6, H + 4, C.sofaDark); r(ctx, X + 1, Y, 11, H, C.sofa); }
  r(ctx, X, Y - 3, 16, 3, C.sofaDark); r(ctx, X, Y + H, 16, 3, C.sofaDark);
}

function drawCoffeeTable(ctx, tx, ty) {
  const X = tx * T, Y = ty * T;
  r(ctx, X + 1, Y + 1, 30, 11, '#8d6e63'); r(ctx, X + 1, Y + 1, 30, 1, '#a1887f'); r(ctx, X + 1, Y + 12, 30, 3, '#5d4037');
  r(ctx, X + 4, Y + 3, 8, 6, '#ef5350'); r(ctx, X + 5, Y + 4, 6, 1, '#fff');
  r(ctx, X + 20, Y + 3, 4, 5, '#fafafa'); r(ctx, X + 21, Y + 3, 2, 1, '#6d4c41');
}

function drawRug(ctx, x0, y0, w, h, c1, c2, c3) {
  const X = x0 * T, Y = y0 * T, W = w * T, H = h * T;
  r(ctx, X + 2, Y + 4, W - 4, H - 6, c1);
  r(ctx, X + 5, Y + 7, W - 10, H - 12, c2);
  for (let i = 0; i < w; i++) r(ctx, X + 8 + i * 16, Y + 10, 4, H - 18, c3);
}

function drawTable(ctx) {
  const X = TABLE.x * T, Y = TABLE.y * T, W = TABLE.w * T, H = TABLE.h * T;
  r(ctx, X + 1, Y + 1, W - 2, H - 4, C.deskTop); r(ctx, X + 1, Y + 1, W - 2, 1, C.deskHi);
  r(ctx, X + 1, Y + H - 3, W - 2, 3, C.deskFront);
  r(ctx, X + 10, Y + 6, 10, 7, '#cfd8dc'); r(ctx, X + 11, Y + 7, 8, 5, '#455a64');      // laptop
  r(ctx, X + 34, Y + 10, 8, 6, '#fafafa'); r(ctx, X + 52, Y + 6, 4, 5, '#fafafa');      // papers, cup
  r(ctx, X + 62, Y + 8, 6, 8, '#fff59d');                                              // sticky notes
}

function drawKitchen(ctx) {
  const Y = 12 * T;
  // counter along the bottom wall
  const X = 15 * T, W = 7 * T;
  r(ctx, X, Y - 4, W, 6, '#cfd8dc'); r(ctx, X, Y + 2, W, 14, '#78909c'); r(ctx, X, Y - 4, W, 1, '#eceff1');
  for (let i = 1; i < 7; i++) r(ctx, X + i * T, Y + 4, 1, 10, '#607d8b');
  r(ctx, 16 * T + 3, Y - 12, 10, 10, '#37474f'); r(ctx, 16 * T + 5, Y - 9, 3, 2, '#ef5350'); r(ctx, 16 * T + 6, Y - 5, 4, 3, '#fafafa'); // coffee machine
  r(ctx, 18 * T + 2, Y - 3, 12, 4, '#90a4ae'); r(ctx, 18 * T + 7, Y - 8, 2, 5, '#b0bec5');                                          // sink
  r(ctx, 20 * T + 1, Y - 12, 14, 9, '#eceff1'); r(ctx, 20 * T + 2, Y - 11, 9, 7, '#263238'); r(ctx, 20 * T + 12, Y - 10, 2, 2, '#66bb6a'); // microwave
  r(ctx, 15 * T + 3, Y - 9, 6, 6, '#ffca28'); r(ctx, 17 * T + 4, Y - 7, 4, 4, '#e57373');                                           // fruit bowl, mug
  // fridge
  r(ctx, 22 * T + 1, 11 * T - 10, 14, 42, '#eceff1'); r(ctx, 22 * T + 1, 11 * T + 6, 14, 1, '#b0bec5');
  r(ctx, 22 * T + 2, 11 * T - 6, 1, 8, '#90a4ae'); r(ctx, 22 * T + 2, 11 * T + 10, 1, 10, '#90a4ae');
  r(ctx, 22 * T + 8, 11 * T - 4, 4, 3, '#ff7043'); r(ctx, 22 * T + 5, 11 * T + 12, 4, 3, '#42a5f5');                                 // magnets
  // water cooler
  r(ctx, 13 * T + 4, Y - 10, 8, 8, '#81d4fa'); r(ctx, 13 * T + 5, Y - 9, 2, 5, '#b3e5fc');
  r(ctx, 13 * T + 3, Y - 2, 10, 15, '#eceff1'); r(ctx, 13 * T + 6, Y + 3, 4, 2, '#42a5f5');
  // bistro tables + stools
  for (const tx of [15, 20]) {
    const bx = tx * T, by = 9 * T;
    r(ctx, bx + 2, by + 2, 12, 9, '#8d6e63'); r(ctx, bx + 2, by + 2, 12, 1, '#a1887f'); r(ctx, bx + 7, by + 11, 2, 4, '#5d4037');
    r(ctx, bx + 5, by + 4, 3, 4, '#fafafa');
  }
  for (const s of seats.stool) { const sx = s.x * T, sy = s.y * T; r(ctx, sx + 4, sy + 6, 8, 4, '#546e7a'); r(ctx, sx + 7, sy + 10, 2, 4, '#37474f'); }
}

function drawPrinter(ctx, tx, ty) {
  const X = tx * T, Y = ty * T;
  r(ctx, X + 1, Y + 2, 14, 30, '#8d6e63'); r(ctx, X + 1, Y + 2, 14, 1, '#a1887f');
  r(ctx, X + 2, Y - 4, 12, 9, '#cfd8dc'); r(ctx, X + 4, Y - 6, 8, 3, '#fafafa'); r(ctx, X + 10, Y - 2, 2, 1, '#66bb6a');
}

function drawCabinet(ctx, tx, ty) {
  const X = tx * T, Y = ty * T;
  r(ctx, X + 1, Y - 4, 14, 36, '#90a4ae'); r(ctx, X + 1, Y - 4, 14, 1, '#b0bec5');
  for (let i = 0; i < 4; i++) { r(ctx, X + 2, Y - 2 + i * 8, 12, 7, '#78909c'); r(ctx, X + 6, Y + 1 + i * 8, 4, 1, '#cfd8dc'); }
  r(ctx, X + 3, Y - 9, 6, 5, '#fff59d'); // sticky pad on top
}

function drawLamp(ctx, tx, ty) {
  const X = tx * T, Y = ty * T;
  r(ctx, X + 4, Y + 13, 8, 2, '#37474f'); r(ctx, X + 7, Y - 4, 2, 17, '#546e7a');
  r(ctx, X + 2, Y - 12, 12, 9, '#ffe082'); r(ctx, X + 3, Y - 4, 10, 1, '#ffca28');
}

// Pre-render everything that never changes into an offscreen canvas.
function renderBackground(desks) {
  buildLayout(desks);
  const cv = document.createElement('canvas');
  cv.width = MAP_W * T; cv.height = MAP_H * T;
  const ctx = cv.getContext('2d');
  drawFloor(ctx);
  drawWalls(ctx);

  // north wall decor
  drawWhiteboard(ctx, 1, 2); drawWindow(ctx, 4, 2); drawClock(ctx, 6); drawWindow(ctx, 7, 2); drawBookshelf(ctx, 10, 2);
  drawWindow(ctx, 13, 2); drawPainting(ctx, 16, 2, ['#5c6bc0', '#7cb342', '#ffca28']); drawPainting(ctx, 18, 1, ['#26a69a', '#8d6e63', '#ef5350']);
  drawWindow(ctx, 20, 2);

  drawRug(ctx, 15, 2, 6, 4, '#d9a441', '#e9bd5f', '#dcaa4c');          // lounge rug
  drawRug(ctx, 2, 9, 7, 4, '#4a5a8c', '#56689e', '#4f6094');           // meeting rug
  DESK_SPOTS.slice(0, deskCount).forEach(([dx, dy]) => { drawDesk(ctx, dx, dy); drawChairSeat(ctx, dx, dy + 1, 'up'); });
  drawTable(ctx);
  for (const s of seats.table) drawChairSeat(ctx, s.x, s.y, s.dir);
  drawSofaH(ctx, SOFA.x0, SOFA.x1, SOFA.top, 'down'); drawSofaH(ctx, SOFA.x0, SOFA.x1, SOFA.bottom, 'up');
  drawArmchair(ctx, SOFA.x0 - 1, 3, 4, 'right'); drawArmchair(ctx, SOFA.x1 + 1, 3, 4, 'left');
  drawCoffeeTable(ctx, 17, 4);
  drawKitchen(ctx);
  drawPrinter(ctx, 1, 9);
  drawCabinet(ctx, 11, 9);
  drawLamp(ctx, 22, 6);
  for (const [x, y] of PLANTS) drawPlant(ctx, x, y);
  return cv;
}

// Pieces drawn in front of seated characters (chair backs, sofa back). Each has a depth `y`
// so it is sorted together with the characters: it covers whoever sits in it, but not
// someone walking past further down the room.
function foregroundItems() {
  const items = [];
  for (const s of seats.desk) items.push({ y: s.y * T + 14.5, draw: ctx => drawChairBack(ctx, s.x, s.y) });
  for (const s of seats.table) if (s.dir === 'up') items.push({ y: s.y * T + 14.5, draw: ctx => drawChairBack(ctx, s.x, s.y) });
  items.push({ y: SOFA.bottom * T + 15.5, draw: ctx => drawSofaHBack(ctx, SOFA.x0, SOFA.x1, SOFA.bottom) });
  return items;
}

// Each computer screen shows what its agent is doing right now:
//   code   → an editor with code (and red/green diff lines) being typed
//   term   → a terminal printing output, blinking cursor
//   search → a document being scanned with a highlight bar
//   think  → "thinking" dots
//   idle   → a calm desktop
// screens: { deskIndex: 'code' | 'term' | 'search' | 'think' | 'idle' | 'waiting' }
const hash = n => { n = (n ^ 61) ^ (n >>> 16); n = n + (n << 3); n = n ^ (n >>> 4); n = Math.imul(n, 0x27d4eb2d); return (n ^ (n >>> 15)) >>> 0; };

function drawMonitors(ctx, screens, t) {
  DESK_SPOTS.slice(0, deskCount).forEach(([dx, dy], i) => {
    const kind = screens[i];
    if (!kind) return;
    const sx = dx * T + 8 - 10, sy = dy * T - 13, SW = 20, SH = 14; // screen area
    const px = (x, y, w, h, c) => r(ctx, sx + x, sy + Math.round(y), Math.min(w, SW - x), h, c);

    if (kind === 'idle') {
      px(0, 0, SW, SH, '#2b5d8a');
      px(1, 1, 3, 3, '#ffd54f'); px(1, 5, 3, 3, '#e0e0e0'); px(1, 9, 3, 3, '#81c784');
      px(0, 13, SW, 1, '#1e3f5e');
      return;
    }
    if (kind === 'waiting') {
      px(0, 0, SW, SH, '#3b2f12');
      if (Math.floor(t / 400) % 2) { px(9, 2, 2, 7, '#ffca28'); px(9, 10, 2, 2, '#ffca28'); }
      return;
    }
    if (kind === 'code') {
      px(0, 0, SW, SH, '#1e1e2e');
      px(0, 0, 3, SH, '#2a2a3d');                       // line-number gutter
      const step = Math.floor(t / 160);
      for (let line = 0; line < 6; line++) {
        const n = hash(step + line * 977 + i * 31);
        px(1, 1 + line * 2, 1, 1, '#555a7a');
        const kindRoll = n % 9;
        const col = kindRoll === 0 ? '#ef5350' : kindRoll === 1 ? '#66bb6a' : ['#82aaff', '#c792ea', '#ffcb6b', '#89ddff', '#c3e88d'][n % 5];
        const indent = (n >> 3) % 4, len = 3 + ((n >> 5) % 11);
        if (kindRoll <= 1) px(3, line * 2 + 0.5, SW - 3, 2, kindRoll === 0 ? '#3a1f26' : '#1f3a26');
        px(4 + indent, 1 + line * 2, len, 1, col);
      }
      if (Math.floor(t / 300) % 2) px(4 + (step % 12), 11, 1, 2, '#ffffff'); // cursor
      return;
    }
    if (kind === 'term') {
      px(0, 0, SW, SH, '#0b0f0b');
      const step = Math.floor(t / 220);
      for (let line = 0; line < 5; line++) {
        const n = hash(step + line + i * 13);
        const prompt = (step + line) % 4 === 0;
        if (prompt) { px(1, 1 + line * 2.5, 2, 1, '#66bb6a'); px(4, 1 + line * 2.5, 4 + n % 9, 1, '#e0e0e0'); }
        else px(1, 1 + line * 2.5, 3 + n % 15, 1, n % 7 === 0 ? '#ef5350' : '#7fd17f');
      }
      if (Math.floor(t / 350) % 2) px(1, 12, 2, 1, '#e0e0e0');
      return;
    }
    if (kind === 'search') {
      px(0, 0, SW, SH, '#f4f1e8');
      for (let line = 0; line < 6; line++) px(2, 1 + line * 2, 6 + hash(line + i) % 11, 1, '#9e9e9e');
      const bar = Math.floor(t / 140) % 12;
      px(1, bar, SW - 2, 2, 'rgba(255,214,0,0.55)');
      px(13, 8, 4, 4, '#4a4a5a'); px(14, 9, 2, 2, '#bfe3ff'); px(16, 12, 2, 1, '#4a4a5a'); // magnifier
      return;
    }
    // think
    px(0, 0, SW, SH, '#141a2e');
    const phase = Math.floor(t / 300) % 4;
    for (let d = 0; d < 3; d++) px(5 + d * 4, 6, 2, 2, d < phase ? '#4fc3f7' : '#2a3557');
  });
}

window.Office = {
  T, MAP_W, MAP_H, SPAWN, FREE_AREA, seats, hangouts,
  renderBackground, foregroundItems, drawMonitors, findPath, walkable,
  get deskCount() { return deskCount; },
};
})();
