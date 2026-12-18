// The Butterfly 2.6.4 desktop test uses the initial 800 x 600 window at 1x.
// Check content regions rather than depending on a full screenshot hash.
type Image = { width: number; height: number; pixels: Uint8Array };

function pixel(image: Image, x: number, y: number) {
  const i = (image.width * y + x) * 3;
  return image.pixels.subarray(i, i + 3);
}

function dark(image: Image, x: number, y: number, w: number, h: number) {
  let count = 0;
  for (let row = y; row < y + h; ++row) {
    for (let i = 3 * (row * image.width + x); i < 3 * (row * image.width + x + w); i += 3) {
      if (image.pixels[i] < 120 && image.pixels[i + 1] < 120 && image.pixels[i + 2] < 120) ++count;
    }
  }
  return count;
}

function sized(image: Image) {
  return image.width === 800 && image.height === 600 && image.pixels.length === 800 * 600 * 3;
}

export function templates(image: Image) {
  return sized(image) && pixel(image, 70, 164)[0] > 180 && pixel(image, 66, 184)[2] < 155 &&
    pixel(image, 150, 505).every(c => c > 238) && pixel(image, 440, 505).every(c => c < 20) &&
    dark(image, 30, 390, 175, 40) > 200;
}

export function editor(image: Image) {
  // The page slides in from the right. Before selecting the pen, wait
  // for its icon to reach the click target at (482, 42).
  return sized(image) && dark(image, 80, 22, 140, 34) > 75 && (pen(image) || dark(image, 475, 30, 18, 20) > 45) &&
    dark(image, 460, 546, 70, 39) > 40 && dark(image, 160, 148, 500, 320) === 0;
}

export function pen(image: Image) {
  if (!sized(image)) return false;
  const red = pixel(image, 224, 108);
  const cyan = pixel(image, 704, 108);
  return red[0] > 200 && red[1] < 80 && cyan[0] < 80 && cyan[1] > 145 && cyan[2] > 155;
}

export function discardPrompt(image: Image) {
  // The close dialog can race autosave. Check the dimmed canvas, the
  // light dialog and its text and three buttons before touching it.
  if (!sized(image) || !pixel(image, 400, 180).every(c => c > 150 && c < 200) ||
      !pixel(image, 400, 310).every(c => c > 215) ||
      dark(image, 110, 232, 580, 42) < 650 || dark(image, 110, 282, 235, 28) < 100) return false;
  return [473, 563, 648].every(x => {
    let blue = 0;
    for (let y = 338; y <= 355; y++) for (let i = x - 30; i <= x + 30; i++) {
      const [r, g, b] = pixel(image, i, y);
      if (r < 160 && b > g + 25 && b > r + 50) blue++;
    }
    return blue > 25;
  });
}

export const stroke: [number, number][] = [];
for (let i = 0; i <= 8; i++) stroke.push([231 + 13 * i, 285 + 14 * i]);
export const corner = stroke.length - 1;
for (let i = 1; i <= 15; i++) stroke.push([335 + 15 * i, 397 - 14 * i]);

// Butterfly smooths the stroke, and X11 can coalesce motion events.
function nearInk(image: Image, [x, y]: [number, number]) {
  return dark(image, x - 10, y - 10, 21, 21) >= 4;
}

function firstArm(image: Image) {
  return stroke.slice(0, corner + 1).filter(point => nearInk(image, point)).length >= 6;
}

// While the pen is down, the smoothed line can lag one point behind
// the cursor. Require ink near the bend before reversing direction.
export function reachedCorner(image: Image) {
  return pen(image) && firstArm(image) &&
    (nearInk(image, stroke[corner - 1]) || nearInk(image, stroke[corner]));
}

export function drawn(image: Image) {
  if (!pen(image)) return false;
  const ink = dark(image, 160, 148, 500, 320);
  if (ink < 450 || ink > 3200) return false;
  return firstArm(image) && stroke.slice(corner + 1).filter(point => nearInk(image, point)).length >= 12;
}
