const files = new Map([
  ['dynapro', '1 Grass Dynapro KSH 10.2025.pdf'],
  ['dynaneo', '1 Grass Dynaneo 10.2025.pdf'],
  ['vionaro-v13', '1 Grass Vionaro KSH 10.2025.pdf'],
  ['v8', '1 Grass V8 KSH.pdf'],
  ['dwd', '1 Grass DWD KSH 11.2026.pdf'],
  ['nova-pro-one', '1 Grass Nova Pro One KSH 10.2025.pdf'],
  ['tiomos', '1 Grass Tiomos KSH 10.2025.pdf'],
  ['sensomatic', '1 Grass Sensomatic KSH 10.2025.pdf'],
  ['kinvaro', '1 Grass Kinvaro KSH 10.2025.pdf'],
  ['nexis', '1 Grass Nexis KSH 10.2025.pdf'],
]);

function series(value = '') {
  return value.trim().toLowerCase().replace(/^grass\s+/, '').replace(/^vionaro$/, 'vionaro v13').replace(/\s+/g, '-');
}

export function originalKSHPDF(catalog, articles) {
  const identity = /^ksh:catalog:(.+)$/.exec(catalog.exchangeId ?? '') ??
    /^ksh:catalog:(.+)$/.exec(catalog.id ?? '');
  let filename = files.get(identity?.[1]);
  if (!filename) {
    const title = /^KSH\s*\/\s*GRASS\s*·\s*(.+?)(?:\s*—\s*копие)*$/i.exec(catalog.name);
    filename = files.get(series(title?.[1]));
  }
  if (!filename && articles.length && articles.every(article =>
    article.externalId?.startsWith('ksh:product:') || /^KSH\s*\/\s*GRASS$/i.test(article.supplier ?? ''))) {
    const categories = new Set(articles.map(article => series(article.category)));
    if (categories.size === 1) filename = files.get([...categories][0]);
  }
  return filename ? 'https://obkov.com/downloads/' + encodeURIComponent(filename) : null;
}
