import { crc32, deflateSync, inflateSync } from "node:zlib";

export type Frame = { width: number; height: number; pixels: Buffer };

function dimensions(width: number, height: number) {
  if (!width || !height || width > 1280 || height > 800) throw new Error("Invalid Xvfb frame size");
  return width * height;
}

// Xvfb at 24-bit depth on the two supported little-endian CPUs returns a
// TrueColor ZPixmap. The XWD header itself uses network byte order.
export function readWindow(data: Buffer): Frame {
  if (data.length < 100) throw new Error("Missing XWD header");
  const header = Array.from({ length: 25 }, (_, i) => data.readUInt32BE(i * 4));
  const [size, version, format, depth, width, height, offset, order] = header;
  const count = dimensions(width, height);
  const start = size + 12 * header[19];
  if (size < 100 || version !== 7 || format !== 2 || depth !== 24 || offset !== 0 || order !== 0 ||
      header[11] !== 32 || header[12] !== width * 4 || header[13] !== 4 ||
      header[14] !== 0xff0000 || header[15] !== 0xff00 || header[16] !== 0xff ||
      start + count * 4 !== data.length) throw new Error("Expected 24-bit Xvfb TrueColor pixels");
  const pixels = Buffer.allocUnsafe(3 * count);
  for (let i = start, j = 0; i < data.length; i += 4) {
    pixels[j++] = data[i + 2];
    pixels[j++] = data[i + 1];
    pixels[j++] = data[i];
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
