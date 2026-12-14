export const maxImageBytes = 3 * 1024 * 1024;
export const maxJSONBytes = 32 * 1024 * 1024;
const imageFormats = {
  'image/png': bytes => bytes.startsWith('\x89PNG\r\n\x1a\n'),
  'image/jpeg': bytes => bytes.startsWith('\xff\xd8\xff'),
  'image/webp': bytes => bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP',
  'image/gif': bytes => bytes.startsWith('GIF87a') || bytes.startsWith('GIF89a'),
};

export function safeURL(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\u0000-\u001f\\]/u.test(value) ||
      !/^https?:\/\//i.test(value)) throw new Error('Въведи пълен HTTP или HTTPS адрес.');
  const url = new URL(value);
  if (!url.hostname || url.username || url.password) throw new Error('Адресът не може да съдържа потребителски данни.');
  return url.href;
}

export function verifyImage(image) {
  if (image.kind === 'external') {
    safeURL(image.url);
    return;
  }
  if (image.kind !== 'local' || !Object.hasOwn(imageFormats, image.mime)) throw new Error('Допустими са PNG, JPEG, WebP и GIF.');
  const {data} = image;
  if (typeof data !== 'string' || !data.length || data.length > maxImageBytes * 4 / 3 ||
      data.length % 4 || /[^A-Za-z0-9+/=]/.test(data)) throw new Error('Невалидно или прекалено голямо Base64 изображение (до 3 MiB).');
  let bytes;
  try { bytes = atob(data); } catch { throw new Error('Невалидно Base64 изображение.'); }
  if (bytes.length > maxImageBytes || !imageFormats[image.mime](bytes)) {
    throw new Error('Съдържанието на изображението не отговаря на формата.');
  }
}

export async function localImage(file) {
  if (!file || file.size > maxImageBytes || !Object.hasOwn(imageFormats, file.type)) {
    throw new Error('Избери PNG, JPEG, WebP или GIF до 3 MiB.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const image = {kind: 'local', mime: file.type, data: btoa(binary)};
  verifyImage(image);
  return image;
}

export function renderImage(target, image, alt = '', autoLoad = false) {
  verifyImage(image);
  const element = document.createElement('img');
  element.alt = alt;
  element.decoding = 'async';
  element.loading = 'lazy';
  element.referrerPolicy = 'no-referrer';
  if (image.kind === 'local') {
    element.src = 'data:' + image.mime + ';base64,' + image.data;
    target.append(element);
  } else if (autoLoad) {
    element.src = safeURL(image.url);
    target.append(element);
  } else {
    const load = document.createElement('button');
    load.type = 'button';
    load.className = 'secondary';
    load.textContent = 'Зареди външно изображение';
    load.onclick = () => {
      element.src = safeURL(image.url);
      load.replaceWith(element);
    };
    target.append(load);
  }
  const label = document.createElement('small');
  label.className = 'muted';
  label.textContent = image.kind === 'local' ? 'Локално изображение · достъпно офлайн' : 'Външно изображение · изисква интернет';
  target.append(label);
}
