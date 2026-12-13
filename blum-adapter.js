import {eurosToCents} from './import-model.js';

const masterName = 'Всички артикули';
const orderName = 'Order Form';
const breakdownName = 'Разбивка на комплектите';
const volumeName = 'Обемни отстъпки';

function value(sheet, row, column) {
  const cell = sheet?.['!data']?.[row - 1]?.[column - 1];
  return cell?.t === 'e' ? undefined : cell?.v;
}

function code(sheet, row, column) {
  const cell = sheet?.['!data']?.[row - 1]?.[column - 1];
  return cell?.v == null || cell.t === 'e' ? '' : String(cell.w ?? cell.v).trim();
}

function lastRow(sheet) {
  return XLSX.utils.decode_range(sheet['!ref']).e.r + 1;
}

function price(sheet, row, col) {
  const raw = value(sheet, row, col);
  return typeof raw === 'number' && raw >= 0 ? eurosToCents(raw) : undefined;
}

function round(value) {
  return Math.round(value + Number.EPSILON * Math.max(1, Math.abs(value)));
}

export const blumAdapter = {
  id: 'gstroy-blum-v20',
  resembles({Sheets: sheets}) {
    return Boolean(sheets[orderName] && (sheets[masterName] || sheets[breakdownName]));
  },
  matches({Sheets: sheets}) {
    return value(sheets[masterName], 1, 11) === 'Комплект? (Set)' &&
      value(sheets[orderName], 3, 8) === 'Клиентска цена без ДДС' &&
      value(sheets[orderName], 3, 9) === 'Клиентска цена с ДДС' &&
      value(sheets[breakdownName], 1, 5) === 'Количество' &&
      value(sheets[breakdownName], 1, 9) === 'Обща цена на комплект (без ДДС)';
  },
  extract({Sheets: sheets, Workbook: workbook}) {
    const master = sheets[masterName];
    const order = sheets[orderName];
    const breakdown = sheets[breakdownName];
    const volume = sheets[volumeName];
    const discount = value(sheets['Инструкции'], 8, 2);
    if (!workbook?.Names?.some(({Name, Ref}) => Name === 'Discount' && /Инструкции'?!\$B\$8$/.test(Ref)) ||
        typeof discount !== 'number' || discount < 0 || discount > 1 || !volume) {
      throw new Error('Файлът съвпада с формуляра на GStroy, но липсва разпозната клиентска или обемна отстъпка.');
    }

    const rows = new Map();
    const issues = [];
    const warnings = [];
    const details = {componentRows: 0, breakdownDifferences: 0, calculatedGross: 0, zeroPrices: 0, volumeRules: 0};
    const issue = (sheet, row, message) => issues.push({source: sheet + ' · ред ' + row, message});
    for (let row = 2; row <= lastRow(master); row++) {
      const id = code(master, row, 1);
      const name = String(value(master, row, 2) ?? '').trim();
      if (!id && !name) continue;
      const isSet = value(master, row, 11);
      if (!id || !name || !['Да', 'Не'].includes(isSet)) {
        issue(masterName, row, 'Невалиден идентификатор, наименование или обозначение за комплект.');
        continue;
      }
      if (rows.has(id)) throw new Error('Дублиран Nomenclature ID в основния списък на GStroy.');
      const manufacturerCode = code(master, row, 4);
      const manufacturerInd = code(master, row, 5);
      const barcode = code(master, row, 3);
      const orderCode = code(master, row, 6);
      const data = {
        externalId: id, name, kind: isSet === 'Да' ? 'kit' : 'article',
        code: manufacturerCode || orderCode,
        manufacturerCode, manufacturerInd, orderCode, barcode,
        manufacturer: 'Blum', supplier: 'GStroy',
        family: code(master, row, 7), category: code(master, row, 8),
        subcategory: code(master, row, 9), unit: code(master, row, 10),
        discount: round(discount * 10000) / 100,
        components: [], breakdownNetPriceCents: null, breakdownRow: null,
        listNetPriceCents: null, individualNetPriceCents: null, individualGrossPriceCents: null,
        grossPriceCalculated: false, quoteQuantity: 0, volumeRule: null,
      };
      if (data.kind === 'article') {
        data.listNetPriceCents = price(master, row, 12) ?? null;
        data.individualNetPriceCents = price(master, row, 13) ?? null;
        if (data.listNetPriceCents == null || data.individualNetPriceCents == null) {
          issue(masterName, row, 'Липсва числова каталожна или кеширана клиентска цена.');
        }
      }
      rows.set(id, {source: masterName + ' · ред ' + row, data});
    }

    const volumeRules = new Map();
    // Row 305 is the sheet footer. The supplier defines rows 4–303 as the data range.
    for (let row = 4; row <= Math.min(lastRow(volume), 303); row++) {
      const id = code(volume, row, 1);
      if (!id) continue;
      const threshold = value(volume, row, 4);
      const pack = code(volume, row, 5);
      const rate = value(volume, row, 6);
      if (!rows.has(id) || volumeRules.has(id) || !(typeof threshold === 'number' && threshold > 0) ||
          !(typeof rate === 'number' && rate >= 0 && rate <= 1)) {
        issue(volumeName, row, 'Невалидно или повторено правило по количество.');
        continue;
      }
      volumeRules.set(id, {threshold, pack, rate});
    }
    details.volumeRules = volumeRules.size;

    let kit;
    for (let row = 2; row <= lastRow(breakdown); row++) {
      const marker = String(value(breakdown, row, 1) ?? '').trim();
      const id = code(breakdown, row, 3);
      if (marker === 'КОМПЛЕКТ') {
        kit = rows.get(id)?.data;
        if (kit?.kind !== 'kit' || kit.breakdownRow) {
          issue(breakdownName, row, 'Непознат или повторен комплект.');
          kit = undefined;
          continue;
        }
        kit.breakdownRow = row;
        kit.breakdownNetPriceCents = price(breakdown, row, 9) ?? null;
      } else if (marker === '└ съставна част') {
        const component = rows.get(id)?.data;
        const quantity = value(breakdown, row, 5);
        if (!kit || !component || component.kind === 'kit' || !(typeof quantity === 'number' && quantity > 0)) {
          issue(breakdownName, row, 'Компонентът няма валиден комплект, артикул или количество.');
          continue;
        }
        component.kind = 'component';
        kit.components.push({
          externalId: id,
          code: component.code,
          orderCode: code(breakdown, row, 2),
          name: String(value(breakdown, row, 4) ?? component.name),
          quantity,
          listNetPriceCents: price(breakdown, row, 6) ?? null,
          individualNetPriceCents: price(breakdown, row, 7) ?? null,
          lineNetPriceCents: price(breakdown, row, 8) ?? null,
        });
        const part = kit.components.at(-1);
        if (part.listNetPriceCents == null || part.individualNetPriceCents == null || part.lineNetPriceCents == null ||
            round(part.listNetPriceCents * (1 - discount)) !== part.individualNetPriceCents ||
            round(quantity * part.individualNetPriceCents) !== part.lineNetPriceCents) {
          issue(breakdownName, row, 'Липсва цена на компонент или кешираните стойности се разминават с формулите.');
        }
        details.componentRows++;
      }
    }

    const orderRows = new Map();
    let duplicates = 0;
    for (let row = 5; row <= lastRow(order); row++) {
      const id = code(order, row, 2);
      if (!id) continue;
      if (!rows.has(id)) {
        issue(orderName, row, 'Артикулът липсва от основния списък.');
        continue;
      }
      const quote = {
        listNetPriceCents: price(order, row, 7) ?? null,
        individualNetPriceCents: price(order, row, 8) ?? null,
        individualGrossPriceCents: price(order, row, 9) ?? null,
        quoteQuantity: value(order, row, 10) ?? 0,
      };
      if (orderRows.has(id)) {
        duplicates++;
        if (JSON.stringify(orderRows.get(id)) !== JSON.stringify(quote)) {
          throw new Error('Повторен Nomenclature ID с различни цени или количества в Order Form.');
        }
        continue;
      }
      orderRows.set(id, quote);
    }

    for (const {data, source} of rows.values()) {
      const quote = orderRows.get(data.externalId);
      const volumeRule = volumeRules.get(data.externalId);
      if (volumeRule) data.volumeRule = volumeRule;
      if (data.kind === 'kit' && (!data.components.length || data.breakdownNetPriceCents !==
          data.components.reduce((sum, component) => sum + component.lineNetPriceCents, 0))) {
        issues.push({source, message: 'Липсва разбивка на комплекта или сборът на компонентите не съвпада.'});
      }
      if (quote) {
        const base = data.kind === 'kit' ? data.components.reduce((sum, component) =>
          sum + component.quantity * component.listNetPriceCents, 0) : data.listNetPriceCents;
        const applied = volumeRule && quote.quoteQuantity >= volumeRule.threshold ?
          Math.max(discount, volumeRule.rate) : discount;
        const prior = data.individualNetPriceCents;
        Object.assign(data, quote);
        data.priceSource = orderName;
        data.discount = round(applied * 10000) / 100;
        if (quote.listNetPriceCents == null || quote.individualNetPriceCents == null ||
            quote.individualGrossPriceCents == null) {
          issues.push({source, message: 'Липсва кеширан резултат за цена в Order Form.'});
        } else if (round(base) !== quote.listNetPriceCents ||
            round(quote.listNetPriceCents * (1 - applied)) !== quote.individualNetPriceCents ||
            round(quote.individualNetPriceCents * 1.2) !== quote.individualGrossPriceCents ||
            (prior != null && applied === discount && prior !== quote.individualNetPriceCents)) {
          issues.push({source, message: 'Кешираната цена в Order Form се разминава с проверката на формулата.'});
        }
      } else {
        data.priceSource = masterName;
        if (data.kind === 'kit') issues.push({source, message: 'Комплектът няма ценови ред в Order Form.'});
        if (data.individualNetPriceCents != null) {
          data.individualGrossPriceCents = round(data.individualNetPriceCents * 1.2);
          data.grossPriceCalculated = true;
          details.calculatedGross++;
          if (round(data.listNetPriceCents * (1 - discount)) !== data.individualNetPriceCents) {
            issues.push({source, message: 'Кешираната клиентска цена се разминава с формулата за отстъпка.'});
          }
        }
      }
      if (data.breakdownNetPriceCents != null && data.breakdownNetPriceCents !== data.individualNetPriceCents) {
        details.breakdownDifferences++;
      }
      if (data.listNetPriceCents === 0) details.zeroPrices++;
    }

    warnings.push('Валутата не е обозначена в Excel. Потвърди EUR преди запис.');
    if (details.breakdownDifferences) warnings.push(details.breakdownDifferences +
      ' комплекта имат различен сбор на закръглените компоненти. Клиентската цена е от Order Form, а сборът е запазен отделно.');
    if (details.zeroPrices) warnings.push(details.zeroPrices + ' артикула имат изрично записана нулева цена.');
    if (details.calculatedGross) warnings.push(details.calculatedGross +
      ' клиентски цени с ДДС са изчислени с 20% според формулата на доставчика.');
    return {tables: [{name: 'Blum · GStroy', rows: [...rows.values()], issues, warnings, duplicates, details}],
      hidden: [], confirmCurrency: true, sourceId: blumAdapter.id};
  },
};
