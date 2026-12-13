importScripts('./vendor/xlsx.core.min.js');

let workbook;

self.onmessage = async ({data}) => {
  const request = data?.request;
  try {
    const {deduplicate, standardAdapter, describeColumns, readTable} = await import('./import-adapters.js');
    function preview(table) {
      const parsed = deduplicate(table.rows);
      return {...table, ...parsed, issues: [...table.issues, ...parsed.issues]};
    }
    if (request) {
      const sheet = workbook.Sheets[data.sheet];
      const result = data.mapping ? preview(readTable(sheet, data.sheet, data.mapping)) :
        describeColumns(sheet, data.headerRow);
      self.postMessage({request, result});
      return;
    }
    const file = data;
    const csv = /\.csv$/i.test(file.name);
    if (!csv && !/\.xlsx$/i.test(file.name)) throw new Error('Избери XLSX или CSV файл.');
    const input = csv ? new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer()) :
      await file.arrayBuffer();
    workbook = XLSX.read(input, {
      type: csv ? 'string' : 'array', raw: true, dense: true, cellFormula: true, cellNF: true, WTF: false,
    });
    if (csv) {
      const {tables, hidden} = standardAdapter.extract(workbook);
      self.postMessage({tables: tables.map(preview), hidden, sourceId: standardAdapter.id});
      return;
    }
    const {blumAdapter} = await import('./blum-adapter.js');
    if (blumAdapter.matches(workbook)) {
      self.postMessage(blumAdapter.extract(workbook));
      return;
    }
    if (/blum.*order.*form/i.test(file.name) || blumAdapter.resembles(workbook)) {
      throw new Error('Този BLUM Order Form е с непозната структура.');
    }
    const hidden = [];
    const tables = [];
    for (const [index, name] of workbook.SheetNames.entries()) {
      if (workbook.Workbook?.Sheets?.[index]?.Hidden) hidden.push(name);
      else if (workbook.Sheets[name]?.['!ref']) tables.push({name, ...describeColumns(workbook.Sheets[name])});
    }
    if (!tables.length) throw new Error('Няма видими листове с данни.');
    self.postMessage({tables, hidden, sourceId: standardAdapter.id, mapping: true});
  } catch (error) {
    self.postMessage({request, error: error.message});
  }
};
