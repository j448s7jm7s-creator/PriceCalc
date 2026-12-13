importScripts('./vendor/xlsx.core.min.js');

self.onmessage = async ({data: file}) => {
  try {
    const [{deduplicate, standardAdapter}, {blumAdapter}] = await Promise.all([
      import('./import-adapters.js'), import('./blum-adapter.js'),
    ]);
    const csv = /\.csv$/i.test(file.name);
    if (!csv && !/\.xlsx$/i.test(file.name)) throw new Error('Избери XLSX или CSV файл.');
    const input = csv ? new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer()) :
      await file.arrayBuffer();
    const workbook = XLSX.read(input, {
      type: csv ? 'string' : 'array', raw: true, dense: true, cellFormula: true, cellNF: true,
    });
    if (!csv && blumAdapter.matches(workbook)) {
      self.postMessage(blumAdapter.extract(workbook));
      return;
    }
    if (!csv && (/blum.*order.*form/i.test(file.name) || blumAdapter.resembles(workbook))) {
      throw new Error('Този BLUM Order Form е с непозната структура.');
    }
    const extracted = standardAdapter.extract(workbook);
    const tables = extracted.tables.map(table => {
      const parsed = deduplicate(table.rows);
      return {...table, ...parsed, issues: [...table.issues, ...parsed.issues]};
    });
    self.postMessage({tables, hidden: extracted.hidden, sourceId: standardAdapter.id});
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
