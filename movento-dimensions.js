// Nominal lengths in the manufacturer's MOVENTO runner table:
// https://publications.blum.com/2026/catalogue/en/420/
const nominalLengths = {
  '760H': [250, 270, 300, 320, 350, 380, 400, 420, 450, 480, 500, 520, 550, 600],
  '766H': [450, 500, 520, 550, 580, 600, 650, 700, 750],
};
const lengthByRunner = new Map(Object.entries(nominalLengths).flatMap(([series, lengths]) =>
  lengths.map(length => [series + length + '0S', length])));

export function moventoNominalLength(article) {
  if (article.supplier !== 'GStroy' || article.manufacturer?.toLowerCase() !== 'blum') return '';
  const models = (article.name ?? '').toUpperCase().match(/\b76[06]H\d{4}[BS]\b/g) ?? [];
  if (models.length !== 1) return '';
  const model = models[0];
  const runner = model.slice(0, -1) + 'S';
  const length = lengthByRunner.get(runner);
  if (!length) return '';
  if (model.endsWith('B') && (article.kind !== 'kit' || !article.components?.some(part =>
    (part.code ?? '').toUpperCase() === runner))) return '';
  if (model.endsWith('S') && (article.manufacturerCode || article.code || '').toUpperCase() !== runner) return '';
  return length + ' мм';
}
