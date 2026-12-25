// Sizes, times and status lines in plain words.
export function bytes(value) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) { value /= 1000; unit++; }
  return (unit && value < 9.95 ? value.toFixed(1) : Math.round(value)) + ' ' + units[unit];
}
const lists = new Intl.ListFormat('en-GB');
/** 'horror, comedy and crime' */
export const listed = words => lists.format(words);
export const speed = value => bytes(value) + '/s';
export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const people = count => count === 1 ? '1 person' : count + ' people';
export function timeLeft(seconds) {
  if (seconds < 60) return 'less than a minute left';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `about ${hours} h ${minutes % 60} min left` : `about ${Math.round(hours / 24)} days left`;
}
export function minutesLeft(seconds) { const minutes = Math.max(1, Math.round(seconds / 60)); return minutes < 60 ? `${minutes} min left` : `${Math.floor(minutes / 60)} h ${minutes % 60} min left`; }
export function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds)), h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
export function progressLine(item) {
  const size = `${bytes(item.downloaded)} of ${bytes(item.length)}`;
  switch (item.state) {
    case 'checking': return 'Checking what is already here';
    case 'paused': return item.downloaded >= item.length ? `Finished, ${bytes(item.length)}. Not sharing.` : `Paused at ${size}`;
    case 'done': return `Finished, ${bytes(item.length)}`;
    case 'missing': return 'The files were moved, changed or deleted.';
    case 'error': return item.error ?? 'Something went wrong.';
    case 'seeding': return `Finished, ${bytes(item.length)}. ` + (item.uploadSpeed > 1000 ? `Sharing with ${people(item.peers)} at ${speed(item.uploadSpeed)}.` : 'Ready to share.');
  }
  if (!item.peers) return `${size}. Looking for people sharing this.`;
  const rate = item.downloadSpeed > 1000 ? ` at ${speed(item.downloadSpeed)}, ${timeLeft((item.length - item.downloaded) / item.downloadSpeed)}` : '';
  return `${size}${rate}. Connected to ${people(item.peers)}.`;
}
