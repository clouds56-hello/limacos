import { expect, test } from "bun:test";
import { crc32, inflateSync } from "node:zlib";
import { packFrame, readWindow, toPng, unpackFrame } from "./frame";

function xwd() {
  const data = Buffer.alloc(108 + 12 + 8);
  const fields = [108, 7, 2, 24, 2, 1, 0, 0, 32, 0, 32, 32, 8, 4,
    0xff0000, 0xff00, 0xff, 8, 256, 1, 2, 1, 0, 0, 0];
  fields.forEach((field, i) => data.writeUInt32BE(field, 4 * i));
  data.write("private", 100);
  data.set([9, 7, 27, 0, 0, 255, 150, 255], 120);
  return data;
}

test("XWD byte order, color table and window title are separate from RGB evidence", () => {
  const frame = readWindow(xwd());
  expect(frame).toEqual({ width: 2, height: 1, pixels: Buffer.from([27, 7, 9, 150, 255, 0]) });
  const png = toPng(frame);
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(png.includes("private")).toBe(false);
  expect(png.readUInt32BE(16)).toBe(2);
  expect(png.readUInt32BE(20)).toBe(1);
  const chunks: string[] = [];
  for (let cursor = 8; cursor < png.length;) {
    const end = cursor + 8 + png.readUInt32BE(cursor);
    const kind = png.toString("ascii", cursor + 4, cursor + 8);
    chunks.push(kind);
    expect(png.readUInt32BE(end)).toBe(crc32(png.subarray(cursor + 4, end)));
    if (kind === "IDAT") expect(inflateSync(png.subarray(cursor + 8, end))).toEqual(Buffer.from([0, ...frame.pixels]));
    cursor = end + 4;
  }
  expect(chunks).toEqual(["IHDR", "IDAT", "IEND"]);
});

test("unexpected XWD layouts and lengths are rejected before reading the pixels", () => {
  for (const [index, value] of [[0, 0], [1, 6], [4, 0], [5, 801], [7, 1], [11, 24], [12, 6], [14, 0], [19, 0xffff]]) {
    const data = xwd();
    data.writeUInt32BE(value, 4 * index);
    expect(() => readWindow(data)).toThrow();
  }
  expect(() => readWindow(xwd().subarray(0, 70))).toThrow();
  expect(() => readWindow(xwd().subarray(0, -1))).toThrow();
});

test("composited XWD captures use packed BGR inside each padded row and linear lookup tables", () => {
  const start = 108 + 12 * 256;
  const data = Buffer.alloc(start + 16);
  xwd().copy(data, 0, 0, 108);
  for (const [i, value] of [[5, 2], [10, 8], [11, 24], [13, 5], [19, 256], [21, 2]]) {
    data.writeUInt32BE(value, 4 * i);
  }
  for (let i = 0; i < 256; i++) {
    const pos = 108 + i * 12;
    data.writeUInt32BE(i * 0x010101, pos);
    for (const offset of [4, 6, 8]) data.writeUInt16BE(i * 257, pos + offset);
  }
  data.set([3, 2, 1, 6, 5, 4, 190, 185, 9, 8, 7, 12, 11, 10, 190, 185], start);
  expect(readWindow(data)).toEqual({
    width: 2, height: 2, pixels: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
  });
  for (const offset of [0, 4, 6, 8]) {
    const changed = Buffer.from(data);
    changed[108 + 12 * 255 + offset] ^= 1;
    expect(() => readWindow(changed)).toThrow("linear RGB");
  }
  for (const [i, value] of [[10, 32], [11, 32], [12, 6], [13, 4], [17, 7], [18, 255], [19, 255]]) {
    const changed = Buffer.from(data);
    changed.writeUInt32BE(value, 4 * i);
    expect(() => readWindow(changed)).toThrow("linear RGB");
  }
});

test("the ARM64 window transfer is bounded and rejects corrupt or incomplete data", () => {
  const frame = readWindow(xwd());
  const packed = packFrame(frame);
  expect(unpackFrame(packed, 2, 1)).toEqual(frame);
  expect(() => unpackFrame(packed, 1, 1)).toThrow();
  expect(() => unpackFrame(packed, 4, 2)).toThrow();
  expect(() => unpackFrame([packed[0]], 2, 1)).toThrow();
  expect(() => unpackFrame([Buffer.alloc(65537), Buffer.alloc(1)], 2, 1)).toThrow();
  expect(() => unpackFrame([Buffer.from("invalid"), Buffer.alloc(0)], 2, 1)).toThrow();
  expect(() => packFrame({ ...frame, width: 3 })).toThrow();
  expect(() => toPng({ ...frame, height: 2 })).toThrow();
});
