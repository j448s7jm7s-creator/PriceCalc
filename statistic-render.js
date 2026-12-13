import {renderImage, safeURL} from './portable-safety.js';
import {chartTypes} from './statistics.js';

const number = new Intl.NumberFormat('bg-BG', {maximumSignificantDigits: 12});
const colors = ['#d3ad54', '#a8ac71', '#c49772', '#8eafaf', '#9c93bb', '#c98e91', '#86a692', '#bdad7e'];
const colorAt = (point, index) => point.color ?? colors[index % colors.length];
const valueLabel = (value, unit) => number.format(value) + (unit ? ' ' + unit : '');

function externalLink(node, label, url) {
  const link = node('a', 'external-document-link', label);
  link.href = safeURL(url);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function inline(node, target, text) {
  const patterns = /\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;
  let previous = 0;
  for (const match of text.matchAll(patterns)) {
    target.append(text.slice(previous, match.index));
    const [raw, bold, emphasis, code, label, url] = match;
    if (url) {
      try { target.append(externalLink(node, label, url)); } catch { target.append(raw); }
    } else {
      target.append(node(bold ? 'strong' : emphasis ? 'em' : 'code', '', bold ?? emphasis ?? code));
    }
    previous = match.index + raw.length;
  }
  target.append(text.slice(previous));
}

function formattedText(node, block) {
  const content = node('div', 'formatted-document-text');
  let list;
  for (const line of block.text.split(/\r?\n/)) {
    if (/^[-*] /.test(line)) {
      if (!list) {
        list = node('ul');
        content.append(list);
      }
      const item = node('li');
      inline(node, item, line.slice(2));
      list.append(item);
    } else {
      list = null;
      if (line.trim()) {
        const paragraph = node('p');
        inline(node, paragraph, line);
        content.append(paragraph);
      }
    }
  }
  return content;
}

export function numericScale(values) {
  let min = 0;
  let max = 0;
  for (const {value} of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const span = max - min;
  return {min, max, zero: span ? -min / span : 0, at: value => span ? (value - min) / span : 0};
}

function chartLegend(node, block) {
  const list = node('ul', 'stat-chart-legend');
  block.values.forEach((point, index) => {
    const row = node('li');
    const swatch = node('span', 'stat-swatch');
    swatch.style.backgroundColor = block.type === 'pie' ? colorAt(point, index) :
      point.color ?? (block.type === 'line' ? colors[0] : 'var(--accent)');
    swatch.setAttribute('aria-hidden', 'true');
    row.append(swatch, node('span', '', point.label), node('strong', '', valueLabel(point.value, block.unit)));
    list.append(row);
  });
  return list;
}

function horizontal(node, block, scale) {
  const list = node('ul', 'stat-horizontal');
  block.values.forEach(point => {
    const row = node('li');
    const heading = node('div', 'comparison-row-heading');
    heading.append(node('span', '', point.label), node('strong', 'comparison-price', valueLabel(point.value, block.unit)));
    const track = node('div', 'stat-track');
    track.setAttribute('aria-hidden', 'true');
    const zero = node('i', 'stat-zero');
    zero.style.left = scale.zero * 100 + '%';
    const bar = node('span', 'stat-bar');
    const end = scale.at(point.value);
    bar.style.left = Math.min(scale.zero, end) * 100 + '%';
    bar.style.width = Math.abs(end - scale.zero) * 100 + '%';
    if (point.color) bar.style.backgroundColor = point.color;
    track.append(bar, zero);
    row.append(heading, track);
    list.append(row);
  });
  return list;
}

function vertical(node, block, scale) {
  const viewport = node('div', 'stat-vertical-viewport');
  viewport.setAttribute('aria-hidden', 'true');
  const plot = node('div', 'stat-vertical');
  plot.style.gridTemplateColumns = 'repeat(' + block.values.length + ', minmax(36px, 1fr))';
  const zero = node('i', 'stat-zero');
  zero.style.bottom = scale.zero * 100 + '%';
  plot.append(zero);
  block.values.forEach(point => {
    const column = node('div', 'stat-column');
    const bar = node('span', 'stat-bar');
    const end = scale.at(point.value);
    bar.style.bottom = Math.min(scale.zero, end) * 100 + '%';
    bar.style.height = Math.abs(end - scale.zero) * 100 + '%';
    if (point.color) bar.style.backgroundColor = point.color;
    column.append(bar);
    plot.append(column);
  });
  viewport.append(plot);
  return viewport;
}

function line(node, block, scale) {
  const canvas = node('canvas', 'stat-line');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = 800;
  canvas.height = 270;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const inset = 16;
  const width = canvas.width - inset * 2;
  const height = canvas.height - inset * 2;
  const y = value => inset + height * (1 - scale.at(value));
  const x = index => inset + width * (block.values.length === 1 ? 0.5 : index / (block.values.length - 1));
  ctx.beginPath();
  ctx.strokeStyle = '#aaa28c';
  ctx.lineWidth = 2;
  ctx.moveTo(inset, y(0));
  ctx.lineTo(inset + width, y(0));
  ctx.stroke();
  ctx.beginPath();
  ctx.strokeStyle = colors[0];
  ctx.lineWidth = 4;
  block.values.forEach((point, index) => index ? ctx.lineTo(x(index), y(point.value)) : ctx.moveTo(x(index), y(point.value)));
  ctx.stroke();
  block.values.forEach((point, index) => {
    if (block.values.length > 200 && !point.color) return;
    ctx.beginPath();
    ctx.fillStyle = point.color ?? colors[0];
    ctx.arc(x(index), y(point.value), 4.5, 0, 2 * Math.PI);
    ctx.fill();
  });
  return canvas;
}

function pie(node, block) {
  const chart = node('div', 'stat-pie');
  chart.setAttribute('aria-hidden', 'true');
  const sum = block.values.reduce((total, point) => total + point.value, 0);
  let stop = 0;
  const segments = [];
  block.values.forEach((point, index) => {
    if (!point.value) return;
    const start = stop;
    stop += point.value / sum * 100;
    segments.push(colorAt(point, index) + ' ' + start + '% ' + Math.min(stop, 100) + '%');
  });
  if (segments.length) chart.style.background = 'conic-gradient(' + segments.join(', ') + ')';
  return chart;
}

function chart(node, block) {
  const element = node('figure', 'stat-chart stat-chart-' + block.type);
  if (block.title || block.unit) {
    const label = node('figcaption', '', block.title || 'Диаграма');
    if (block.unit) label.append(node('small', 'muted', block.unit));
    element.append(label);
  }
  const scale = numericScale(block.values);
  if (block.type === 'horizontal') {
    element.append(horizontal(node, block, scale));
  } else {
    const drawing = block.type === 'vertical' ? vertical(node, block, scale) :
      block.type === 'line' ? line(node, block, scale) : pie(node, block);
    element.append(drawing, chartLegend(node, block));
  }
  return element;
}

function table(node, block) {
  const viewport = node('div', 'stat-table-viewport');
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', block.title || 'Таблица');
  const element = node('table', 'stat-table');
  if (block.title) element.append(node('caption', '', block.title));
  const head = node('thead');
  const headers = node('tr');
  for (const title of block.columns) {
    const cell = node('th', '', title);
    cell.scope = 'col';
    headers.append(cell);
  }
  head.append(headers);
  const body = node('tbody');
  for (const row of block.rows) {
    const item = node('tr');
    for (const value of row) item.append(node('td', '', value == null ? '—' :
      typeof value === 'number' ? number.format(value) : String(value)));
    body.append(item);
  }
  element.append(head, body);
  viewport.append(element);
  return viewport;
}

export function renderBlock(node, block) {
  if (chartTypes.has(block.type)) return chart(node, block);
  switch (block.type) {
    case 'title': return node('h2', '', block.text);
    case 'subtitle': return node('h3', '', block.text);
    case 'text': return formattedText(node, block);
    case 'table': return table(node, block);
    case 'divider': return node('hr');
    case 'link': {
      const row = node('p');
      row.append(externalLink(node, block.label, block.url), node('small', 'muted', ' · Външен линк'));
      return row;
    }
    case 'image': {
      const figure = node('figure', 'stat-image');
      renderImage(figure, block.image, block.alt ?? '');
      if (block.caption) figure.append(node('figcaption', '', block.caption));
      return figure;
    }
  }
}
