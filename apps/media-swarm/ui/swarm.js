// Progress as a swarm: every column of dots is one stretch of the download, and lights up when its pieces land.
// Skipping ahead in a film shows as a second cluster further along. New arrivals flash, then settle.
const rows = 4, arrivals = new WeakMap();
const still = matchMedia('(prefers-reduced-motion: reduce)');

export function drawSwarm(canvas, map, dimmed) {
  const memory = arrivals.get(canvas) ?? {map: '', since: [], frame: 0};
  arrivals.set(canvas, memory);
  const now = performance.now();
  if (memory.map.length === map.length) for (let i = 0; i < map.length; i++) if (map[i] > memory.map[i]) memory.since[i] = now;
  memory.map = map; memory.dimmed = dimmed;
  cancelAnimationFrame(memory.frame);
  paint(canvas, memory);
}
function paint(canvas, memory) {
  const width = canvas.clientWidth, height = canvas.clientHeight, scale = devicePixelRatio || 1;
  if (!width) return;
  if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) { canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale); }
  const context = canvas.getContext('2d'), {map, since, dimmed} = memory, columns = map.length || 120, step = width / columns, gap = height / rows, now = performance.now();
  context.setTransform(scale, 0, 0, scale, 0, 0); context.clearRect(0, 0, width, height);
  let moving = false;
  for (let column = 0; column < columns; column++) {
    const level = Number(map[column] ?? 0), lit = level === 9 ? rows : Math.ceil(level * (rows - 1) / 9), fresh = still.matches ? 0 : Math.max(0, 1 - (now - (since[column] ?? -1e9)) / 900);
    if (fresh > 0) moving = true;
    for (let row = 0; row < rows; row++) {
      // Which dot of a column lights first differs per column, so a partly filled stretch looks gathered, not stacked.
      const on = (row + column * 3) % rows < lit, x = (column + .5 + (row % 2 ? .22 : -.22)) * step, y = (row + .5) * gap;
      context.beginPath();
      context.arc(x, y, on ? Math.min(step, gap) * (.42 + fresh * .16) : 1.1, 0, 7);
      context.fillStyle = !on ? '#5a4491' : dimmed ? '#7f69b3' : fresh > 0 ? `color-mix(in srgb, #f3e9ff ${Math.round(fresh * 100)}%, #a874ff)` : '#a874ff';
      context.fill();
    }
  }
  if (moving) memory.frame = requestAnimationFrame(() => paint(canvas, memory));
}
