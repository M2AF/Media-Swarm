// A picture for titles that have none: a swarm gathering at a point, always the same one for the same title.
const palette = ['#a874ff', '#a874ff', '#7a45d6', '#d4aeff', '#f3e9ff'];
function numbers(text) {
  let seed = 2166136261;
  for (const letter of text) seed = Math.imul(seed ^ letter.codePointAt(0), 16777619);
  return () => { seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x6d2b79f5 | 0; return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296; };
}
export function swarmArt(title, square = false) {
  const next = numbers(title), height = square ? 200 : 300, ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 200 ${height}`); svg.setAttribute('preserveAspectRatio', 'xMidYMid slice'); svg.setAttribute('aria-hidden', 'true');
  const goal = [70 + 70 * next(), height * (.35 + .3 * next())], streams = Array.from({length: 4}, () => { const angle = 6.28 * next(); return [100 + 190 * Math.cos(angle), height / 2 + 210 * Math.sin(angle), next() * 120 - 60]; });
  for (let i = 0; i < 170; i++) {
    const [x, y, bend] = streams[i % 4], t = Math.sqrt(next()), spread = 46 * (1 - t) + 22, curve = Math.sin(t * 3.14) * bend, dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', (x + (goal[0] - x) * t + curve + (next() - .5) * spread).toFixed(1));
    dot.setAttribute('cy', (y + (goal[1] - y) * t - curve + (next() - .5) * spread).toFixed(1));
    dot.setAttribute('r', (.8 + 4.2 * t * next()).toFixed(1)); dot.setAttribute('fill', palette[Math.floor(next() * palette.length)]); dot.setAttribute('opacity', (.35 + .65 * t).toFixed(2));
    svg.append(dot);
  }
  return svg;
}
