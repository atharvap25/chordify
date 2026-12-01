import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

function crc32(buffer) {
  let crc = ~0;
  for (let index = 0; index < buffer.length; index += 1) {
    crc ^= buffer[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type);
  const body = Buffer.concat([name, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function createPng(size, paint) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);

  const blend = (x, y, red, green, blue, alpha) => {
    if (x < 0 || y < 0 || x >= size || y >= size || alpha <= 0) return;
    const offset = y * stride + 1 + x * 4;
    const cover = Math.min(1, alpha);
    raw[offset] = Math.round(raw[offset] * (1 - cover) + red * cover);
    raw[offset + 1] = Math.round(raw[offset + 1] * (1 - cover) + green * cover);
    raw[offset + 2] = Math.round(raw[offset + 2] * (1 - cover) + blue * cover);
    raw[offset + 3] = 255;
  };

  for (let y = 0; y < size; y += 1) raw[y * stride] = 0;
  paint(blend, size);

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function fillRoundRect(px, x, y, width, height, radius, color) {
  const [red, green, blue] = color;
  const right = x + width;
  const bottom = y + height;
  for (let py = Math.floor(y); py < Math.ceil(bottom); py += 1) {
    for (let px0 = Math.floor(x); px0 < Math.ceil(right); px0 += 1) {
      const sampleX = px0 + 0.5;
      const sampleY = py + 0.5;
      const dx = Math.abs(sampleX - (x + width / 2)) - (width / 2 - radius);
      const dy = Math.abs(sampleY - (y + height / 2)) - (height / 2 - radius);
      const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
      const inside = Math.min(Math.max(dx, dy), 0);
      const alpha = Math.max(0, Math.min(1, 0.5 - (outside + inside - radius)));
      if (alpha > 0) px(px0, py, red, green, blue, alpha);
    }
  }
}

function fillRect(px, x, y, width, height, color) {
  const [red, green, blue] = color;
  const x0 = Math.round(x);
  const y0 = Math.round(y);
  const x1 = Math.round(x + width);
  const y1 = Math.round(y + height);
  for (let py = y0; py < y1; py += 1) {
    for (let px0 = x0; px0 < x1; px0 += 1) px(px0, py, red, green, blue, 1);
  }
}

function fillCircle(px, cx, cy, radius, color) {
  const [red, green, blue] = color;
  const minX = Math.floor(cx - radius - 1);
  const maxX = Math.ceil(cx + radius + 1);
  const minY = Math.floor(cy - radius - 1);
  const maxY = Math.ceil(cy + radius + 1);
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const alpha = Math.max(0, Math.min(1, radius - distance + 0.5));
      if (alpha > 0) px(x, y, red, green, blue, alpha);
    }
  }
}

function paintIcon(px, size, scale) {
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) px(x, y, 10, 10, 11, 1);
  }

  const card = size * 0.72 * scale;
  const radius = card * 0.16;
  fillRoundRect(px, (size - card) / 2, (size - card) / 2, card, card, radius, [20, 20, 23]);

  const left = size * (0.5 - 0.2 * scale);
  const right = size * (0.5 + 0.2 * scale);
  const top = size * (0.5 - 0.24 * scale);
  const bottom = size * (0.5 + 0.24 * scale);
  const stringCount = 6;
  const fretCount = 4;
  const stringX = (index) => left + ((right - left) * index) / (stringCount - 1);
  const fretY = (index) => top + ((bottom - top) * index) / (fretCount - 1);

  for (let index = 0; index < stringCount; index += 1) {
    const x = stringX(index);
    fillRect(px, x - size * 0.004, top, size * 0.008, bottom - top, [63, 63, 70]);
  }

  for (let index = 0; index < fretCount; index += 1) {
    const y = fretY(index);
    const thick = index === 0 ? size * 0.014 : size * 0.006;
    fillRect(px, left, y - thick / 2, right - left, thick, [244, 244, 245]);
  }

  const dots = [
    [1, 0],
    [2, 1],
    [5, 2],
  ];
  for (const [stringIndex, fretIndex] of dots) {
    const x = stringX(stringIndex);
    const y = (fretY(fretIndex) + fretY(fretIndex + 1)) / 2;
    fillCircle(px, x, y, size * 0.032 * scale, [245, 158, 11]);
  }
}

function writeIcon(filename, size, scale) {
  const png = createPng(size, (px) => paintIcon(px, size, scale));
  writeFileSync(new URL(`../public/${filename}`, import.meta.url), png);
}

writeIcon('icon-192.png', 192, 1);
writeIcon('icon-512.png', 512, 1);
writeIcon('icon-maskable-512.png', 512, 0.78);
