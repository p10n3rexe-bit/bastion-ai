import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';

const registry = JSON.parse(await readFile('config/icons.json','utf8'));
assert.equal(Object.keys(registry).length,40);
const crc32 = data => {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};
const paeth = (a,b,c) => {
  const p = a+b-c, pa = Math.abs(p-a), pb = Math.abs(p-b), pc = Math.abs(p-c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};
for (const [name,entry] of Object.entries(registry)) {
  assert.match(name,/^[a-z_]+$/);
  assert.equal(entry.name,name);
  assert.equal(entry.png,'assets/icons/' + name + '.png');
  assert.equal(entry.svg,'assets/icons/' + name + '.svg');
  const svg = await readFile(entry.svg,'utf8');
  assert.match(svg,/stroke-width="2\.25" stroke-linecap="round" stroke-linejoin="round"/);
  assert.doesNotMatch(svg,/<script|href=|onload=/i);
  const buffer = await readFile(entry.png);
  assert.ok(buffer.length <= 512 * 1024,name);
  assert.equal(buffer.subarray(0,8).toString('hex'),'89504e470d0a1a0a',name);
  assert.equal(buffer.readUInt32BE(16),100,name);
  assert.equal(buffer.readUInt32BE(20),100,name);
  assert.deepEqual([...buffer.subarray(24,29)],[8,6,0,0,0],name);
  const chunks = [];
  let ended = false;
  for (let offset=8; offset<buffer.length;) {
    const size = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii',offset+4,offset+8);
    assert.ok(offset+12+size <= buffer.length,name);
    assert.equal(crc32(buffer.subarray(offset+4,offset+8+size)),buffer.readUInt32BE(offset+8+size),name);
    if (type === 'IDAT') chunks.push(buffer.subarray(offset+8,offset+8+size));
    offset += size+12;
    if (type === 'IEND') { ended = offset === buffer.length; break; }
  }
  assert.ok(ended,name);
  const raw = inflateSync(Buffer.concat(chunks),{maxOutputLength:40100});
  assert.equal(raw.length,40100,name);
  let previous = Buffer.alloc(400);
  let transparent = 0, visible = 0;
  for (let y=0;y<100;y++) {
    const filter = raw[y*401], line = Buffer.alloc(400);
    assert.ok(filter <= 4,name);
    for (let x=0;x<400;x++) {
      const a = x>=4 ? line[x-4] : 0, b = previous[x], c = x>=4 ? previous[x-4] : 0;
      line[x] = raw[y*401+x+1] + [0,a,b,Math.floor((a+b)/2),paeth(a,b,c)][filter];
      if (x%4 === 3) {
        if (line[x] === 0) transparent++;
        if (line[x] === 255) visible++;
      }
    }
    previous = line;
  }
  assert.ok(transparent > 100 && visible > 10,name);
  assert.ok(entry.id === null || /^\d{10,24}$/.test(entry.id),name);
}
console.log('40 static Custom Emoji files: valid SVG, PNG 100×100 RGBA, CRC, alpha, size limit.');
