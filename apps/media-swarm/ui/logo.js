// The logo moves only while the app is working on something or music is playing.
const still = matchMedia('(prefers-reduced-motion: reduce)');
export function moveLogo(image, moving) {
  const file = moving && !still.matches ? 'logo-moving.svg' : 'logo-still.svg';
  if (image.getAttribute('src') !== file) image.setAttribute('src', file);
}
