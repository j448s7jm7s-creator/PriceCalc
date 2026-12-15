import {getDocument, GlobalWorkerOptions} from './vendor/pdf.min.mjs';

GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
const maxBytes = 64 * 1024 * 1024;
const hingeCode = String.raw`0033-F\d{3}(?: *\d{3}){2,3}`;
const profiles = [
  ['Nova Pro One', String.raw`003-NPO(?:\.[A-Z0-9]+){4,12}`, String.raw`(?:\d+ +кг\. +Вградено +)?`],
  ['Vionaro V13', String.raw`003-V13(?:\.[A-Z0-9]+){4,12}`],
  ['Dynaneo', String.raw`003-F\d{9,12}`, String.raw`(?:\d+ +кг\. +Вградено +[23]D +)?`],
  ['Dynapro', String.raw`003-DP(?:\.[A-Z0-9]+){3,8}`],
  ['DWD', String.raw`DWD\.\d{3}(?:\.[A-Z0-9-]+){1,6}`, String.raw`(?:[А-Яа-я]+ +\d+ +кг\. +Вградено +)?`],
  ['Kinvaro', hingeCode], ['Nexis', hingeCode], ['Tiomos', hingeCode],
  ['Sensomatic', String.raw`003-F\d{3}(?: *\d{3}){2,3}`],
  ['V8', String.raw`003-V8(?:\.[A-Z0-9]+){2,10}`],
];

function tableRows(items) {
  const tokens = items.filter(item => item.str?.trim() && Math.abs(item.transform[1]) < 0.1)
    .sort((a, b) => b.transform[5] - a.transform[5]);
  const rows = [];
  for (const token of tokens) {
    const [, , , , x, y] = token.transform;
    if (!rows.length || rows.at(-1).y - y > 3.2) rows.push({y, cells: []});
    rows.at(-1).cells.push({x, width: token.width, text: token.str.trim()});
  }
  return rows.map(({y, cells}) => {
    cells.sort((a, b) => a.x - b.x);
    let text = '';
    for (const cell of cells) {
      if (text) text += ' ';
      cell.offset = text.length;
      text += cell.text;
    }
    return {y, cells, text};
  });
}

function extractPage(items, profile) {
  const [name, pattern, technical = ''] = profile;
  const rows = tableRows(items);
  const hits = [];
  const pricePattern = new RegExp(
    String.raw`(?<!\S)(${pattern}) *${technical}(\d+[.,]\d{2}) *€(?=\s|$)`, 'gi');
  for (const row of rows) {
    for (const match of row.text.matchAll(pricePattern)) {
      if (row.text.slice(0, match.index).trimEnd().endsWith('+')) continue;
      const priceOffset = match.index + match[0].lastIndexOf(match[2]);
      const cell = row.cells.findLast(item => item.offset <= priceOffset);
      const priceX = cell.x + cell.width * (priceOffset - cell.offset) / cell.text.length;
      const gross = rows.some(header => {
        if (header.y - row.y < 5 || header.y - row.y > 140) return false;
        const start = header.text.search(/Цен[аи] +с +ДДС/i);
        if (start < 0) return false;
        const label = header.cells.findLast(item => item.offset <= start);
        const headerX = label.x + label.width * (start - label.offset) / label.text.length;
        return priceX >= headerX - 10 && priceX <= headerX + 40;
      });
      if (name === 'Dynapro' && !gross) continue;
      const code = match[1].replaceAll(' ', '').toUpperCase();
      const [eur, cents] = match[2].split(/[.,]/);
      hits.push({code, amount: Number(eur) * 100 + Number(cents), gross});
    }
  }
  return hits;
}

export async function readKSHPDF(file, progress = () => {}) {
  const profile = profiles.find(([name]) => file.name.toLowerCase().includes(name === 'Vionaro V13' ? 'vionaro' : name.toLowerCase()));
  if (!profile) throw new Error('Името на PDF файла трябва да съдържа серията GRASS от ценовата листа на KSH.');
  if (file.size > maxBytes) throw new Error('PDF файлът надвишава 64 MiB.');
  const task = getDocument({data: await file.arrayBuffer(), isEvalSupported: false, useSystemFonts: false,
    disableFontFace: true, useWasm: false,
    standardFontDataUrl: new URL('./vendor/pdf-fonts/', import.meta.url).href});
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 250) throw new Error('PDF файлът надвишава 250 страници.');
    const [name] = profile;
    const rows = new Map();
    const conflicts = new Set();
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const {items} = await page.getTextContent();
      for (const row of extractPage(items, profile)) {
        const previous = rows.get(row.code);
        if (previous && previous.amount !== row.amount) conflicts.add(row.code);
        if (!previous || row.gross && !previous.gross) rows.set(row.code, {...row, pageNumber});
      }
      page.cleanup();
      progress(pageNumber, pdf.numPages);
    }
    const articles = [...rows.values()].filter(row => !conflicts.has(row.code)).map(({code, amount, gross, pageNumber}) => {
      const id = 'ksh:product:' + code;
      return {id, externalId: id, code, name: 'GRASS ' + name + ' · ' + code,
        supplier: 'KSH / GRASS', manufacturer: 'GRASS', category: name,
        [gross ? 'listGrossPriceCents' : 'listPriceCents']: amount,
        priceSource: 'KSH · ' + name + ' · стр. ' + pageNumber + ' · ' + (gross ? 'EUR с ДДС' : 'EUR · непотвърден ДДС')};
    });
    if (!articles.length) throw new Error('Няма еднозначно разчетени кодове с цена в EUR в този документ.');
    const id = 'ksh:catalog:' + name.toLowerCase().replaceAll(' ', '-');
    return {document: {schemaVersion: 1, type: 'catalog', data: {id, name: 'KSH / GRASS · ' + name, articles}},
      conflicts: conflicts.size};
  } finally {
    await task.destroy();
  }
}
