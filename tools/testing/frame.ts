import { crc32, deflateSync, inflateSync } from "node:zlib";

export type Frame = { width: number; height: number; pixels: Buffer };

function dimensions(width: number, height: number) {
  if (!width || !height || width > 1280 || height > 800) throw new Error("Invalid Xvfb frame size");
  return width * height;
}

// A tooltip over the window can make xwd composite into a DirectColor
// image. Only the identity color ramps give the same RGB values as the
// usual TrueColor capture. XWD header and color fields are big-endian.
function linearColors(data: Buffer, offset: number) {
  for (let i = 0; i < 256; i++, offset += 12) {
    if (data.readUInt32BE(offset) !== i * 0x010101 ||
        data.readUInt16BE(offset + 4) !== i * 257 ||
        data.readUInt16BE(offset + 6) !== i * 257 ||
        data.readUInt16BE(offset + 8) !== i * 257) return false;
  }
  return true;
}

export function readWindow(data: Buffer): Frame {
  if (data.length < 100) throw new Error("Missing XWD header");
  const header = Array.from({ length: 25 }, (_, i) => data.readUInt32BE(i * 4));
  const [size, version, format, depth, width, height, offset, order] = header;
  const count = dimensions(width, height);
  const start = size + 12 * header[19];
  const stride = header[12];
  const packed = header[11] === 24 && header[13] === 5 && header[10] === 8 &&
    header[17] === 8 && header[18] === 256 && header[19] === 256;
  if (size < 100 || version !== 7 || format !== 2 || depth !== 24 || offset !== 0 || order !== 0 ||
      stride !== width * 4 || (!packed && (header[11] !== 32 || header[13] !== 4)) ||
      header[14] !== 0xff0000 || header[15] !== 0xff00 || header[16] !== 0xff ||
      start + height * stride !== data.length || (packed && !linearColors(data, size))) {
    throw new Error("Expected 24-bit Xvfb pixels with linear RGB channels");
  }
  const pixels = Buffer.allocUnsafe(3 * count);
  // Packed BGR rows still reserve the same stride as 32-bit BGRX rows.
  for (let y = 0, j = 0; y < height; y++) {
    let i = start + y * stride;
    for (let x = 0; x < width; x++, i += packed ? 3 : 4) {
      pixels[j++] = data[i + 2];
      pixels[j++] = data[i + 1];
      pixels[j++] = data[i];
    }
  }
  return { width, height, pixels };
}

// Send two bounded console records per window. The host supplies the
// expected dimensions and rechecks the pixels before writing any PNGs.
export function packFrame({ width, height, pixels }: Frame) {
  if (pixels.length !== 3 * dimensions(width, height)) throw new Error("Invalid screenshot size");
  const packed = deflateSync(pixels, { level: 5 });
  if (packed.length > 131072) throw new Error("Screenshot exceeds ARM64 console limit");
  return [packed.subarray(0, 65536), packed.subarray(65536)];
}

export function unpackFrame(parts: Buffer[], width: number, height: number): Frame {
  const length = 3 * dimensions(width, height);
  if (parts.length !== 2 || parts.some(part => part.length > 65536)) throw new Error("Invalid screenshot records");
  const pixels = inflateSync(Buffer.concat(parts), { maxOutputLength: length });
  if (pixels.length !== length) throw new Error("Invalid screenshot size");
  return { width, height, pixels };
}

// RGB pixels only. X11 names, clock times and other metadata never enter
// saved images.
export function toPng({ width, height, pixels }: Frame) {
  if (pixels.length !== 3 * dimensions(width, height)) throw new Error("Invalid screenshot size");
  function chunk(name: string, data: Buffer) {
    const part = Buffer.alloc(data.length + 12);
    part.writeUInt32BE(data.length, 0);
    part.write(name, 4);
    data.copy(part, 8);
    part.writeUInt32BE(crc32(part.subarray(4, -4)), part.length - 4);
    return part;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = 3 * width;
  const data = Buffer.alloc((row + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(data, (row + 1) * y + 1, row * y, (y + 1) * row);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header), chunk("IDAT", deflateSync(data)), chunk("IEND", Buffer.alloc(0))]);
}
