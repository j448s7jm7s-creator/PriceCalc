const localSignature = 0x04034b50;
const centralSignature = 0x02014b50;
const endSignature = 0x06054b50;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
const permitted = ['manifest.json', 'data.json'];
export const maxBackupBytes = 128 * 1024 * 1024;

const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});
function checksum(bytes) {
  let result = 0xffffffff;
  for (const byte of bytes) result = (result >>> 8) ^ crcTable[(result ^ byte) & 255];
  return (result ^ 0xffffffff) >>> 0;
}

function check(condition) {
  if (!condition) throw new Error('ZIP файлът е повреден или не е резервно копие на TheRepository.');
}

// PriceCalc uses two uncompressed ZIP entries and no optional headers.
export function writeBackupZip(entries) {
  const files = permitted.map(name => {
    const data = entries[name];
    const label = encoder.encode(name);
    return {data, label, size: data.length, crc: checksum(data)};
  });
  const directoryOffset = files.reduce((total, file) => total + 30 + file.label.length + file.size, 0);
  const directorySize = files.reduce((total, file) => total + 46 + file.label.length, 0);
  const size = directoryOffset + directorySize + 22;
  if (size > maxBackupBytes) throw new Error('Резервното копие надхвърля 128 MiB.');
  const result = new Uint8Array(size);
  const view = new DataView(result.buffer);
  const u16 = (offset, value) => view.setUint16(offset, value, true);
  const u32 = (offset, value) => view.setUint32(offset, value, true);

  let local = 0;
  let central = directoryOffset;
  for (const file of files) {
    u32(local, localSignature);
    u16(local + 4, 20);
    u16(local + 12, 0x21);
    u32(local + 14, file.crc);
    u32(local + 18, file.size);
    u32(local + 22, file.size);
    u16(local + 26, file.label.length);
    result.set(file.label, local + 30);
    result.set(file.data, local + 30 + file.label.length);

    u32(central, centralSignature);
    u16(central + 4, 20);
    u16(central + 6, 20);
    u16(central + 14, 0x21);
    u32(central + 16, file.crc);
    u32(central + 20, file.size);
    u32(central + 24, file.size);
    u16(central + 28, file.label.length);
    u32(central + 42, local);
    result.set(file.label, central + 46);
    local += 30 + file.label.length + file.size;
    central += 46 + file.label.length;
  }
  u32(central, endSignature);
  u16(central + 8, files.length);
  u16(central + 10, files.length);
  u32(central + 12, directorySize);
  u32(central + 16, directoryOffset);
  return result;
}

export function readBackupZip(bytes) {
  check(bytes instanceof Uint8Array && bytes.length >= 22 && bytes.length <= maxBackupBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = offset => view.getUint16(offset, true);
  const u32 = offset => view.getUint32(offset, true);
  const end = bytes.length - 22;
  check(u32(end) === endSignature && u32(end + 4) === 0 && u16(end + 8) === 2 &&
    u16(end + 10) === 2 && u16(end + 20) === 0);
  const directory = u32(end + 16);
  check(directory + u32(end + 12) === end);
  const entries = {};
  let offset = directory;
  let local = 0;
  for (let index = 0; index < permitted.length; index++) {
    check(offset + 46 <= end && local + 30 <= directory && u32(offset) === centralSignature);
    check(u16(offset + 8) === 0 && u16(offset + 10) === 0 && u16(offset + 30) === 0 &&
      u16(offset + 32) === 0 && u16(offset + 34) === 0 && u32(offset + 42) === local);
    const crc = u32(offset + 16);
    const size = u32(offset + 24);
    const length = u16(offset + 28);
    check(u32(offset + 20) === size && offset + 46 + length <= end &&
      u32(local) === localSignature && u16(local + 6) === 0 && u16(local + 8) === 0 &&
      u32(local + 14) === crc && u32(local + 18) === size && u32(local + 22) === size &&
      u16(local + 26) === length && u16(local + 28) === 0);
    const start = local + 30 + length;
    check(start + size <= directory);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + length));
    check(name === permitted[index] && name === decoder.decode(bytes.subarray(local + 30, start)));
    const data = bytes.subarray(start, start + size);
    check(checksum(data) === crc);
    entries[name] = data;
    local = start + size;
    offset += 46 + length;
  }
  check(offset === end && local === directory);
  return entries;
}
