import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { CONFIG, BRAND, STATES, STATE_ORDER, stateTotal } from './config.js';
import { newReportId } from './ids.js';
import { fmtDuration, fmtHours, formatLocal, formatLocalTime, formatDayKey, WEEKDAYS, weekdayIndex, dayRange } from './time.js';
import { ensureDir } from './store.js';

const M = 40;
const C = {
  ink: '#111827',
  muted: '#6B7280',
  rule: '#E5E7EB',
  panel: '#F8FAFC',
  panelEdge: '#E2E8F0',
  accent: '#0F172A',
  brand: BRAND.accent,
  added: '#15803D',
  removed: '#B91C1C',
  grid: '#EDF1F6',
  white: '#FFFFFF',
};

const stateColor = (k) => (STATES[k] || STATES.unknown).color;

function pageWidth(doc) {
  return doc.page.width - doc.page.margins.left - doc.page.margins.right;
}
function bottom(doc) {
  return doc.page.height - doc.page.margins.bottom;
}
function x0(doc) {
  return doc.page.margins.left;
}
function y0(doc) {
  return doc.page.margins.top;
}

function newPage(doc) {
  doc.addPage();
  doc.y = y0(doc);
}

function need(doc, height, y) {
  if (y + height > bottom(doc)) {
    newPage(doc);
    return y0(doc);
  }
  return y;
}

function sectionTitle(doc, text, sub, y) {
  y = need(doc, 40, y);
  doc.font('Helvetica-Bold').fontSize(11).fillColor(C.ink).text(text.toUpperCase(), x0(doc), y, {
    characterSpacing: 0.6,
  });
  let yy = doc.y + 2;
  if (sub) {
    doc.font('Helvetica').fontSize(7.5).fillColor(C.muted).text(sub, x0(doc), yy, { width: pageWidth(doc) });
    yy = doc.y;
  }
  doc
    .strokeColor(C.rule)
    .lineWidth(0.7)
    .moveTo(x0(doc), yy + 3)
    .lineTo(doc.page.width - doc.page.margins.right, yy + 3)
    .stroke();
  return yy + 10;
}

function panel(doc, x, y, w, h) {
  doc.save();
  doc.roundedRect(x, y, w, h, 4).fillAndStroke(C.panel, C.panelEdge);
  doc.restore();
}

// ---------------------------------------------------------------- charts ----

function stackedShareBar(doc, x, y, w, totals, { height = 18 } = {}) {
  const all = stateTotal(totals);
  let cursor = x;
  doc.save();
  doc.roundedRect(x, y, w, height, 3).fill('#F1F5F9');
  for (const k of STATE_ORDER) {
    const frac = all ? totals[k] / all : 0;
    if (frac <= 0) continue;
    const segW = w * frac;
    doc.fillColor(stateColor(k)).rect(cursor, y, Math.max(segW, 0.6), height).fill();
    cursor += segW;
  }
  doc.restore();
  return y + height + 8;
}

function legend(doc, x, y, w, totals, { size = 7.2 } = {}) {
  const all = stateTotal(totals);
  const items = STATE_ORDER.map((k) => ({
    k,
    text: `${STATES[k].label}  ${fmtDuration(totals[k])}  ${all ? ((totals[k] / all) * 100).toFixed(1) : '0.0'}%`,
  }));
  const colW = w / items.length;
  items.forEach((it, i) => {
    const cx = x + i * colW;
    doc.save();
    doc.roundedRect(cx, y + 1.5, 7, 7, 1.5).fill(stateColor(it.k));
    doc.restore();
    doc.font('Helvetica').fontSize(size).fillColor(C.ink).text(it.text, cx + 11, y, {
      width: colW - 12,
      lineBreak: false,
    });
  });
  return y + 14;
}

function statCards(doc, x, y, w, cards, { perRow = 4, cardH = 44, gap = 8 } = {}) {
  const cw = (w - gap * (perRow - 1)) / perRow;
  let cy = y;
  cards.forEach((c, i) => {
    const col = i % perRow;
    if (col === 0 && i > 0) cy += cardH + gap;
    const cx = x + col * (cw + gap);
    panel(doc, cx, cy, cw, cardH);
    doc.font('Helvetica').fontSize(6.6).fillColor(C.muted).text(c.label.toUpperCase(), cx + 8, cy + 7, {
      width: cw - 14,
      lineBreak: false,
    });
    doc.font('Helvetica-Bold').fontSize(13).fillColor(c.color || C.ink).text(String(c.value), cx + 8, cy + 17, {
      width: cw - 14,
      lineBreak: false,
    });
    if (c.note) {
      doc.font('Helvetica').fontSize(6.2).fillColor(C.muted).text(c.note, cx + 8, cy + 33, {
        width: cw - 14,
        lineBreak: false,
      });
    }
  });
  return cy + cardH;
}

/** Vertical stacked bars: hours per local day. */
function hoursPerDayChart(doc, x, y, w, h, days, { maxBars = 31 } = {}) {
  const shown = days.slice(-maxBars);
  if (!shown.length) {
    doc.font('Helvetica').fontSize(8).fillColor(C.muted).text('No data in this window.', x, y);
    return y + 20;
  }
  const maxHours = Math.max(1, ...shown.map((d) => stateTotal(d.totals) / 3600000));
  // Small ranges need decimals, otherwise every tick rounds to the same label.
  const tickLabel = (v) => (maxHours <= 6 ? v.toFixed(1) : String(Math.round(v))) + 'h';
  const axisW = 26;
  const plotX = x + axisW;
  const plotW = w - axisW;
  const plotY = y + 6;
  const plotH = h - 22;

  // y grid
  const ticks = 4;
  doc.save();
  for (let i = 0; i <= ticks; i++) {
    const gy = plotY + plotH - (plotH * i) / ticks;
    doc.strokeColor(C.grid).lineWidth(0.6).moveTo(plotX, gy).lineTo(plotX + plotW, gy).stroke();
    doc
      .font('Helvetica')
      .fontSize(6)
      .fillColor(C.muted)
      .text(tickLabel((maxHours * i) / ticks), x, gy - 3.5, { width: axisW - 4, align: 'right', lineBreak: false });
  }
  doc.restore();

  const slot = plotW / shown.length;
  const barW = Math.max(2, Math.min(16, slot * 0.62));
  shown.forEach((d, i) => {
    const bx = plotX + i * slot + (slot - barW) / 2;
    let by = plotY + plotH;
    for (const k of STATE_ORDER) {
      const hh = (d.totals[k] / 3600000) * (plotH / maxHours);
      if (hh <= 0) continue;
      doc.fillColor(stateColor(k)).rect(bx, by - hh, barW, hh).fill();
      by -= hh;
    }
    if (shown.length <= 16 || i % Math.ceil(shown.length / 12) === 0) {
      const label = formatDayKey(d.dayKey);
      doc.save();
      doc.translate(bx + barW / 2, plotY + plotH + 6).rotate(-60);
      doc
        .font('Helvetica')
        .fontSize(5.6)
        .fillColor(C.muted)
        .text(label, -18, 0, { width: 40, align: 'center', lineBreak: false });
      doc.restore();
    }
  });

  doc
    .strokeColor(C.rule)
    .lineWidth(0.8)
    .moveTo(plotX, plotY + plotH)
    .lineTo(plotX + plotW, plotY + plotH)
    .stroke();
  return y + h;
}

/** Gantt-style timeline, one row per local day, 0-24h axis. */
function dayTimeline(doc, samples, x, y, w, days, { rowH = 13, labelW = 70 } = {}) {
  const chunk = 22;
  let cursorY = y;
  for (let i = 0; i < days.length; i += chunk) {
    const group = days.slice(i, i + chunk);
    const chartW = w - labelW;
    cursorY = need(doc, group.length * rowH + 22, cursorY);
    if (i > 0) {
      doc.font('Helvetica').fontSize(6.5).fillColor(C.muted).text('(continued)', x, cursorY - 2);
      cursorY += 10;
    }
    // hour header
    doc.save();
    for (let hh = 0; hh <= 24; hh += 3) {
      const gx = x + labelW + (chartW * hh) / 24;
      doc
        .font('Helvetica')
        .fontSize(5.8)
        .fillColor(C.muted)
        .text(String(hh).padStart(2, '0'), gx - 6, cursorY, { width: 14, align: 'center', lineBreak: false });
    }
    doc.restore();
    let ry = cursorY + 9;

    for (const d of group) {
      const dayStart = d.startMs;
      const dayLen = d.endMs - d.startMs;
      doc
        .font('Helvetica')
        .fontSize(6.3)
        .fillColor(C.ink)
        .text(`${d.weekday} ${formatDayKey(d.dayKey)}`, x, ry + 2.5, { width: labelW - 6, lineBreak: false });

      // base = no data
      doc.fillColor(STATES.unknown.color).rect(x + labelW, ry, chartW, rowH - 3).fill();

      // hour ticks
      doc.save();
      doc.strokeColor('#DDE3EC').lineWidth(0.4);
      for (let hh = 1; hh < 24; hh++) {
        const gx = x + labelW + (chartW * hh) / 24;
        doc.moveTo(gx, ry).lineTo(gx, ry + rowH - 3).stroke();
      }
      doc.restore();

      const segs = d.segments;
      for (const s of segs) {
        const a = Math.max(0, (s.start - dayStart) / dayLen);
        const b = Math.min(1, (s.end - dayStart) / dayLen);
        if (b <= a) continue;
        doc
          .fillColor(stateColor(s.state))
          .rect(x + labelW + chartW * a, ry, Math.max(0.4, chartW * (b - a)), rowH - 3)
          .fill();
      }
      ry += rowH;
    }
    cursorY = ry + 4;
  }
  return cursorY;
}

/** Weekday x hour-of-day heatmap: colour = dominant state, opacity = coverage. */
function heatmap(doc, x, y, w, days, perHourDay, { colH = 12, labelW = 66 } = {}) {
  const gridW = w - labelW - 22;
  const cellW = gridW / 24;
  const keys = new Set(perHourDay.keys());
  let ry = y;

  // hour labels
  doc.save();
  for (let hh = 0; hh < 24; hh++) {
    doc
      .font('Helvetica')
      .fontSize(5.6)
      .fillColor(C.muted)
      .text(String(hh).padStart(2, '0'), x + labelW + hh * cellW, ry, {
        width: cellW,
        align: 'center',
        lineBreak: false,
      });
  }
  doc.restore();
  ry += 8;

  const dayKeys = days.map((d) => d.dayKey);
  const showAll = dayKeys.length <= 12;
  const rows = showAll ? dayKeys : dayKeys.slice(-12);

  for (const dayKey of rows) {
    doc
      .font('Helvetica')
      .fontSize(6)
      .fillColor(C.ink)
      .text(`${WEEKDAYS[weekdayIndex(dayKey)]} ${formatDayKey(dayKey)}`, x, ry + 2.5, {
        width: labelW - 4,
        lineBreak: false,
      });
    for (let hh = 0; hh < 24; hh++) {
      const cell = perHourDay.get(`${dayKey}|${hh}`);
      const cx = x + labelW + hh * cellW;
      if (!cell) {
        doc.fillColor(STATES.unknown.color).rect(cx + 0.5, ry, cellW - 1, colH - 2).fill();
        continue;
      }
      const total = stateTotal(cell);
      const dominant = STATE_ORDER.slice().sort((a, b) => cell[b] - cell[a])[0];
      const frac = total ? cell[dominant] / total : 0;
      doc.save();
      doc.fillOpacity(0.25 + 0.75 * frac);
      doc.fillColor(stateColor(dominant)).rect(cx + 0.5, ry, cellW - 1, colH - 2).fill();
      doc.restore();
    }
    ry += colH;
  }
  void keys;
  return ry;
}

/** Average active minutes per hour-of-day. */
function hourOfDayChart(doc, x, y, w, h, hourOfDay) {
  const cells = Array.from({ length: 24 }, (_, i) => hourOfDay[i]);
  const maxV = Math.max(1, ...cells.map((c) => stateTotal(c)));
  const plotH = h - 16;
  const cellW = w / 24;
  const barW = Math.max(3, cellW * 0.66);
  cells.forEach((c, i) => {
    const bx = x + i * cellW + (cellW - barW) / 2;
    const baseY = y + plotH;
    let stackY = baseY;
    for (const k of ['online', 'studio', 'ingame']) {
      const hh = ((c[k] || 0) / maxV) * plotH;
      if (hh <= 0) continue;
      doc.fillColor(stateColor(k)).rect(bx, stackY - hh, barW, hh).fill();
      stackY -= hh;
    }
    doc
      .font('Helvetica')
      .fontSize(5.6)
      .fillColor(C.muted)
      .text(String(i).padStart(2, '0'), bx - 2, baseY + 3, { width: barW + 4, align: 'center', lineBreak: false });
  });
  doc
    .strokeColor(C.rule)
    .lineWidth(0.8)
    .moveTo(x, y + plotH)
    .lineTo(x + w, y + plotH)
    .stroke();
  return y + h;
}

/** Horizontal bars for top games. */
function topGamesChart(doc, x, y, w, games, { rowH = 15, maxRows = 10 } = {}) {
  const rows = games.slice(0, maxRows);
  if (!rows.length) {
    doc.font('Helvetica').fontSize(8).fillColor(C.muted).text('No game sessions recorded in this window.', x, y);
    return y + 18;
  }
  const maxMs = rows[0].ms;
  const labelW = Math.min(150, w * 0.38);
  const barMax = w - labelW - 62;
  rows.forEach((g, i) => {
    const ry = y + i * rowH;
    const label = g.name.length > 34 ? g.name.slice(0, 33) + '.' : g.name;
    doc.font('Helvetica').fontSize(7).fillColor(C.ink).text(label, x, ry + 2.5, {
      width: labelW - 6,
      lineBreak: false,
    });
    const bw = Math.max(2, (g.ms / maxMs) * barMax);
    doc.fillColor(stateColor('ingame')).roundedRect(x + labelW, ry + 2, bw, rowH - 6, 1.5).fill();
    doc
      .font('Helvetica')
      .fontSize(6.4)
      .fillColor(C.muted)
      .text(`${fmtDuration(g.ms)} (${g.sessions}x)`, x + labelW + bw + 5, ry + 3, {
        width: 60,
        lineBreak: false,
      });
  });
  return y + rows.length * rowH;
}

/** Weekday totals. */
/** Grouped bar chart: how long sessions typically last, per state. */
function sessionHistogram(doc, x, y, w, h, sessions) {
  const buckets = [
    { label: '<10m', max: 10 },
    { label: '10-30m', max: 30 },
    { label: '30-60m', max: 60 },
    { label: '1-2h', max: 120 },
    { label: '2-4h', max: 240 },
    { label: '4h+', max: Infinity },
  ];
  const counts = buckets.map(() => {
    const empty = {};
    for (const k of STATE_ORDER) empty[k] = 0;
    return empty;
  });
  for (const s of sessions) {
    if (s.state === 'unknown') continue;
    const mins = s.duration / 60000;
    const idx = buckets.findIndex((b) => mins < b.max);
    const i = idx === -1 ? buckets.length - 1 : idx;
    counts[i][s.state] += 1;
  }
  const maxV = Math.max(1, ...counts.flatMap((c) => STATE_ORDER.map((k) => c[k])));
  const plotH = h - 20;
  const slot = w / buckets.length;
  const barW = Math.min(14, (slot - 12) / 3);

  counts.forEach((c, i) => {
    STATE_ORDER.forEach((k, j) => {
      const v = c[k];
      const bh = (v / maxV) * plotH;
      const bx = x + i * slot + (slot - barW * 3) / 2 + j * barW;
      if (bh > 0) doc.fillColor(stateColor(k)).rect(bx, y + plotH - bh, barW - 1.5, bh).fill();
      if (v > 0) {
        doc
          .font('Helvetica')
          .fontSize(5.4)
          .fillColor(C.muted)
          .text(String(v), bx - 2, y + plotH - bh - 7, { width: barW + 2, align: 'center', lineBreak: false });
      }
    });
    doc
      .font('Helvetica')
      .fontSize(6.2)
      .fillColor(C.ink)
      .text(buckets[i].label, x + i * slot, y + plotH + 4, { width: slot, align: 'center', lineBreak: false });
  });

  doc
    .strokeColor(C.rule)
    .lineWidth(0.8)
    .moveTo(x, y + plotH)
    .lineTo(x + w, y + plotH)
    .stroke();
  return y + h;
}

function weekdayChart(doc, x, y, w, h, weekdayHours) {
  const vals = weekdayHours.map((t) => ({ active: stateTotal(t), totals: t }));
  const maxV = Math.max(1, ...vals.map((v) => v.active));
  const slot = w / 7;
  const barW = Math.min(34, slot * 0.5);
  vals.forEach((v, i) => {
    const bx = x + i * slot + (slot - barW) / 2;
    const hA = (v.active / maxV) * (h - 18);
    let stackY = y + (h - 18);
    for (const k of ['online', 'studio', 'ingame']) {
      const hh = ((v.totals[k] || 0) / maxV) * (h - 18);
      if (hh <= 0) continue;
      doc.fillColor(stateColor(k)).rect(bx, stackY - hh, barW, hh).fill();
      stackY -= hh;
    }
    doc
      .font('Helvetica')
      .fontSize(6.4)
      .fillColor(C.ink)
      .text(WEEKDAYS[i], bx - 2, y + h - 14, { width: barW + 4, align: 'center', lineBreak: false });
    if (v.active > 0) {
      doc
        .font('Helvetica')
        .fontSize(6)
        .fillColor(C.muted)
        .text(fmtHours(v.active, 1), bx - 6, y + (h - 18) - hA - 8, {
          width: barW + 12,
          align: 'center',
          lineBreak: false,
        });
    }
  });
  doc
    .strokeColor(C.rule)
    .lineWidth(0.8)
    .moveTo(x, y + h - 18)
    .lineTo(x + w, y + h - 18)
    .stroke();
  return y + h;
}

function table(doc, x, y, w, columns, rows, opts = {}) {
  const { rowH = 13, headerH = 14, fontSize = 6.8 } = opts;
  let cursor = y;

  const drawHeader = (cy) => {
    doc.save();
    doc.rect(x, cy, w, headerH).fill('#EEF2F7');
    doc.restore();
    let cx = x + 4;
    doc.font('Helvetica-Bold').fontSize(fontSize).fillColor(C.ink);
    for (const col of columns) {
      doc.text(col.label, cx, cy + 4, { width: col.width - 4, align: col.align || 'left', lineBreak: false });
      cx += col.width;
    }
    doc.strokeColor(C.rule).lineWidth(0.6).moveTo(x, cy + headerH).lineTo(x + w, cy + headerH).stroke();
    return cy + headerH;
  };

  cursor = need(doc, headerH + rowH * 2, cursor);
  cursor = drawHeader(cursor);

  rows.forEach((row, idx) => {
    if (cursor + rowH > bottom(doc)) {
      newPage(doc);
      cursor = drawHeader(y0(doc));
    }
    if (idx % 2 === 1) {
      doc.save();
      doc.rect(x, cursor, w, rowH).fill('#FAFBFD');
      doc.restore();
    }
    let cx = x + 4;
    doc.font('Helvetica').fontSize(fontSize).fillColor(C.ink);
    for (const col of columns) {
      const val = row[col.key] == null ? '' : String(row[col.key]);
      const truncated = val.length > col.clip ? val.slice(0, col.clip - 1) + '.' : val;
      doc.text(truncated, cx, cursor + 3, {
        width: col.width - 4,
        align: col.align || 'left',
        lineBreak: false,
      });
      cx += col.width;
    }
    cursor += rowH;
  });

  doc.strokeColor(C.rule).lineWidth(0.6).moveTo(x, cursor).lineTo(x + w, cursor).stroke();
  return cursor + 8;
}

// ------------------------------------------------------------------ csv -----

function writeCsv(file, segments, meta = {}) {
  const head = 'start_utc,end_utc,start_local,end_local,state,location,duration_minutes';
  const lines = segments.map((s) => {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    return [
      new Date(s.start).toISOString(),
      new Date(s.end).toISOString(),
      formatLocal(s.start),
      formatLocal(s.end),
      s.state,
      esc(s.location || ''),
      ((s.end - s.start) / 60000).toFixed(1),
    ].join(',');
  });
  ensureDir(file);
  const pre = meta.reportId
    ? [`# s33n report ${meta.reportId} | ${meta.kind || ''} | ${meta.label || ''}`]
    : [];
  fs.writeFileSync(file, [...pre, head, ...lines].join('\n') + '\n', 'utf8');
}

function writeFriendsCsv(file, friends, meta = {}) {
  ensureDir(file);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const added = new Set((friends?.added || []).map((f) => String(f.i)));
  const lines = [];
  lines.push(
    `# s33n report ${meta.reportId || ''} | ${meta.kind || ''} | ${meta.label || ''} | friends as of ${friends?.asOf || 'n/a'}`
  );
  lines.push('user_id,username,display_name,profile_url,status,state,game,place_id');
  const row = (f, status) =>
    [f.i, esc(f.n), esc(f.d), esc(f.u), status, f.s || 'unknown', esc(f.g || ''), f.pid || ''].join(',');
  for (const f of friends?.friends || []) {
    lines.push(row(f, added.has(String(f.i)) ? 'added' : 'normal'));
  }
  for (const f of friends?.removed || []) {
    lines.push(row(f, 'unfriended'));
  }
  for (const f of friends?.others || []) {
    lines.push(row(f, 'not a friend'));
  }
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
}

// --------------------------------------------------------------- render -----

function dayBreakdown(analysis, samples) {
  return analysis.days.map((d) => {
    const { from, to } = dayBounds(d.dayKey);
    const segs = analysis.intervals.filter((iv) => iv.end > from && iv.start < to);
    return {
      ...d,
      startMs: from,
      endMs: to,
      segments: segs.map((s) => ({ start: s.start, end: s.end, state: s.state })),
    };
  });
}

function dayBounds(dayKey) {
  return dayRange(dayKey);
}

export function renderReport(
  analysis,
  {
    title,
    subtitle,
    outputPath,
    samples = [],
    profile = null,
    friends = null,
    reportId = null,
    kindLabel = '',
  } = {}
) {
  ensureDir(outputPath);
  const id = reportId || newReportId();
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: M, bottom: M, left: M, right: M },
    autoFirstPage: true,
    bufferPages: true,
    info: {
      Title: `${title || 'Presence report'} · ${BRAND.name} ${id}`,
      Author: BRAND.name,
      Subject: `s33n report ${id} - presence of Roblox user ${CONFIG.userId}`,
      Keywords: `s33n, report ${id}, roblox, presence, friends, ${CONFIG.userId}`,
      Creator: BRAND.name,
      Producer: BRAND.name,
    },
  });
  void subtitle;
  void kindLabel;
  const stream = fs.createWriteStream(outputPath);
  doc.pipe(stream);

  const W = pageWidth(doc);
  const X = x0(doc);
  const totals = analysis.totals;
  const days = dayBreakdown(analysis, samples);
  const localFrom = formatLocal(analysis.from);
  const localTo = formatLocal(analysis.to);

  // ---- page 1: s33n cover + summary
  doc.save();
  doc.rect(X, y0(doc) - 6, W, 30).fill('#F7F4FE');
  doc.restore();
  doc.font('Helvetica-Bold').fontSize(24).fillColor(C.brand).text(BRAND.name, X + 6, y0(doc) + 1, {
    lineBreak: false,
  });
  doc
    .font('Helvetica')
    .fontSize(6.8)
    .fillColor(C.muted)
    .text(BRAND.tagline, X + 6, y0(doc) + 19, { lineBreak: false });
  doc
    .font('Helvetica')
    .fontSize(7.2)
    .fillColor(C.muted)
    .text(`report id ${id}`, X, y0(doc) + 7, { width: W - 6, align: 'right', lineBreak: false });

  doc
    .font('Helvetica-Bold')
    .fontSize(17)
    .fillColor(C.ink)
    .text('Roblox presence report', X, y0(doc) + 34);
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(C.muted)
    .text(title || 'Presence analysis', X, doc.y + 2);
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(C.ink)
    .text(`Window: ${localFrom} -> ${localTo}  (${CONFIG.timezone}, Roeselare time)`, X, doc.y + 6);
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(C.muted)
    .text(
      `Account: ${profile?.displayName || '?'} (@${profile?.username || CONFIG.userId}) - ${CONFIG.profileUrl}`,
      X,
      doc.y + 3
    );

  let y = doc.y + 8;
  y = bioPanel(doc, X, y, W, friends, profile);
  y += 6;
  y = stackedShareBar(doc, X, y, W, totals, { height: 20 });
  y = legend(doc, X, y, W, totals);

  y += 6;
  const activeShare = analysis.trackedMs ? analysis.activeMs / analysis.trackedMs : 0;
  const cards = [
    { label: 'Tracked time', value: fmtDuration(analysis.trackedMs), note: `${(analysis.coverage * 100).toFixed(1)}% of window covered` },
    { label: 'Offline', value: fmtDuration(totals.offline), note: `${pct(totals.offline, totals)} of tracked`, color: STATES.offline.color },
    { label: 'Online (app/site)', value: fmtDuration(totals.online), note: `${pct(totals.online, totals)} of tracked`, color: STATES.online.color },
    { label: 'In a game', value: fmtDuration(totals.ingame), note: `${pct(totals.ingame, totals)} of tracked`, color: STATES.ingame.color },
    { label: 'Active vs online', value: `${(activeShare * 100).toFixed(0)}%`, note: 'share of tracked time online+ingame' },
    { label: 'Sessions', value: String(analysis.sessionCount), note: `${analysis.ingameSessionCount} game sessions` },
    { label: 'Longest session', value: analysis.longestSession ? fmtDuration(analysis.longestSession.duration) : '-', note: analysis.longestSession ? describeSession(analysis.longestSession) : 'none' },
    { label: 'Longest game', value: analysis.longestIngameSession ? fmtDuration(analysis.longestIngameSession.duration) : '-', note: analysis.longestIngameSession ? clip(analysis.longestIngameSession.location, 28) : 'none' },
  ];
  y = statCards(doc, X, y, W, cards, { perRow: 4, cardH: 46, gap: 8 });

  y += 12;
  y = sectionTitle(
    doc,
    'Hours per day',
    'Total tracked hours per local day, stacked by state. Grey = offline, blue = online in app/site, green = in a game, orange = in Studio.',
    y
  );
  y = hoursPerDayChart(doc, X, y, W, 150, days);

  if (analysis.days.length > 1) {
    y += 10;
    y = sectionTitle(doc, 'Daily averages', '', y);
    const perDayActive = analysis.activeMs / Math.max(1, analysis.days.length);
    const perDayGame = totals.ingame / Math.max(1, analysis.days.length);
    y = statCards(
      doc,
      X,
      y,
      W,
      [
        { label: 'Active / day', value: fmtDuration(perDayActive), note: 'online + in game' },
        { label: 'In game / day', value: fmtDuration(perDayGame), note: 'average', color: STATES.ingame.color },
        { label: 'Days covered', value: String(analysis.days.length), note: 'with at least one sample' },
        { label: 'Distinct games', value: String(analysis.games.length), note: 'places seen' },
      ],
      { perRow: 4, cardH: 40, gap: 8 }
    );
  }

  // ---- page 2: friends, straight from the daily profile snapshot
  newPage(doc);
  friendsSection(doc, X, y0(doc), W, friends, profile);

  // ---- games: the other half of the same story, straight after the people
  newPage(doc);
  let gy = sectionTitle(
    doc,
    'Games',
    `What the account played in this window, then what everyone on the friends list was playing at the last profile snapshot${
      friends?.asOfLocal ? ` (${friends.asOfLocal})` : ''
    }.`,
    y0(doc)
  );
  gy = subHeading(
    doc,
    'The account',
    analysis.games.length
      ? `${analysis.games.length} place${analysis.games.length === 1 ? '' : 's'} · ${fmtDuration(
          analysis.totals.ingame
        )} in a game`
      : 'no game time in this window',
    gy
  );
  gy = topGamesChart(doc, X, gy, W, analysis.games);
  gy += 4;
  if (analysis.games.length > 10) {
    gy = table(
      doc,
      X,
      gy,
      W,
      [
        { key: 'name', label: 'Place', width: W - 190, clip: 70 },
        { key: 'time', label: 'Time', width: 80, align: 'right' },
        { key: 'sessions', label: 'Sessions', width: 60, align: 'right' },
        { key: 'share', label: 'Share', width: 50, align: 'right' },
      ],
      analysis.games.map((g) => ({
        name: g.name,
        time: fmtDuration(g.ms),
        sessions: g.sessions,
        share: pct(g.ms, totals.ingame),
      }))
    );
  }

  gy += 10;
  gy = need(doc, 150, gy);
  gy = friendsGamesSection(doc, X, gy, W, friends);

  // ---- timeline
  newPage(doc);
  let ty = sectionTitle(
    doc,
    'Presence timeline',
    'Every local day as a 24 hour strip. Grey = offline, blue = online (app/site), green = in a game, orange = in Studio, pale = no data (workflow gap).',
    y0(doc)
  );
  ty = dayTimeline(doc, samples, X, ty, W, days);

  ty += 12;
  ty = sectionTitle(
    doc,
    'How long sessions last',
    'Number of sessions per duration bucket, split by state. A session ends when the state changes.',
    ty
  );
  ty = sessionHistogram(doc, X, ty, W, 110, analysis.sessions);
  ty = legend(doc, X, ty, W, totals);

  // ---- page 3: heatmap + hour of day
  newPage(doc);
  let hy = sectionTitle(
    doc,
    'When is the account active',
    'Hour by hour grid: colour shows the dominant state, intensity shows how consistent it was within that hour.',
    y0(doc)
  );
  hy = heatmap(doc, X, hy, W, days, analysis.perHourDay);
  hy += 8;
  hy = legend(doc, X, hy, W, totals);
  hy += 6;
  hy = sectionTitle(doc, 'Time of day profile', 'Total tracked minutes per hour of the day across the whole window.', hy);
  hy = hourOfDayChart(doc, X, hy, W, 120, analysis.hourOfDay);

  hy += 8;
  hy = sectionTitle(doc, 'Weekday profile', 'Active hours per weekday: blue = online, orange = Studio, green = in a game.', hy);
  hy = weekdayChart(doc, X, hy, W, 110, analysis.weekdayHours);

  // ---- sessions
  newPage(doc);
  let sy = sectionTitle(
    doc,
    'Session log',
    'Contiguous periods in one state. Gaps longer than 90 seconds start a new session.',
    y0(doc)
  );
  const sessionRows = analysis.sessions.map((s) => ({
    start: formatLocal(s.start),
    end: formatLocalTime(s.end),
    state: STATES[s.state].label,
    where: s.location || '',
    dur: fmtDuration(s.duration),
  }));
  sy = table(
    doc,
    X,
    sy,
    W,
    [
      { key: 'start', label: 'Start (local)', width: 108, clip: 20 },
      { key: 'end', label: 'End', width: 46, clip: 8 },
      { key: 'state', label: 'State', width: 108, clip: 24 },
      { key: 'where', label: 'Place', width: W - 108 - 46 - 108 - 54 - 8, clip: 60 },
      { key: 'dur', label: 'Duration', width: 54, align: 'right', clip: 10 },
    ],
    sessionRows
  );

  // ---- page 6: data tables
  newPage(doc);
  let dy = sectionTitle(doc, 'Day by day', 'Per local day totals. Coverage shows how much of the day had data.', y0(doc));
  dy = table(
    doc,
    X,
    dy,
    W,
    [
      { key: 'day', label: 'Day', width: 56, clip: 14 },
      { key: 'wd', label: 'Weekday', width: 38, clip: 10 },
      { key: 'offline', label: 'Offline', width: 50, align: 'right', clip: 10 },
      { key: 'online', label: 'Online', width: 50, align: 'right', clip: 10 },
      { key: 'ingame', label: 'In game', width: 50, align: 'right', clip: 10 },
      { key: 'studio', label: 'Studio', width: 44, align: 'right', clip: 8 },
      { key: 'active', label: 'Active', width: 50, align: 'right', clip: 10 },
      { key: 'cov', label: 'Coverage', width: 44, align: 'right', clip: 8 },
      { key: 'sessions', label: 'Sess.', width: 28, align: 'right', clip: 6 },
      { key: 'top', label: 'Top place', width: W - 56 - 38 - 50 * 4 - 44 - 44 - 28, clip: 40 },
    ],
    analysis.days.map((d) => ({
      day: formatDayKey(d.dayKey),
      wd: d.weekday,
      offline: fmtHours(d.totals.offline, 1) + 'h',
      online: fmtHours(d.totals.online, 1) + 'h',
      ingame: fmtHours(d.totals.ingame, 1) + 'h',
      studio: fmtHours(d.totals.studio, 1) + 'h',
      active: fmtHours(d.totals.online + d.totals.ingame + d.totals.studio, 1) + 'h',
      cov: ((stateTotal(d.totals) / 86400000) * 100).toFixed(0) + '%',
      sessions: d.sessions,
      top: d.games[0]?.name || '',
    }))
  );

  void dy;

  // s33n chrome on every page: wordmark, report id, page number.
  const range = doc.bufferedPageRange ? doc.bufferedPageRange() : null;
  if (range) {
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      drawChrome(doc, i + 1, range.count, id);
    }
  }
  doc.end();
  void samples;
  return new Promise((resolve) => {
    stream.on('finish', () => resolve(outputPath));
  });
}

function drawChrome(doc, page, total, reportId) {
  const top = doc.page.height - 30;
  doc.save();
  doc
    .strokeColor(C.brand)
    .lineWidth(0.7)
    .moveTo(M, top - 8)
    .lineTo(doc.page.width - M, top - 8)
    .stroke();
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor(C.brand).text(BRAND.name, M, top, { lineBreak: false });
  doc
    .font('Helvetica')
    .fontSize(6.3)
    .fillColor(C.muted)
    .text(`report ${reportId}`, M + 26, top + 2.4, { lineBreak: false });
  doc
    .font('Helvetica')
    .fontSize(6.3)
    .fillColor(C.muted)
    .text(`${BRAND.tagline}  ·  page ${page} / ${total}`, doc.page.width - M - 190, top + 2.4, {
      width: 190,
      align: 'right',
      lineBreak: false,
    });
  doc.restore();
}

function bioPanel(doc, x, y, w, friends, profile) {
  void profile;
  const bio = (friends?.bio || '').trim();
  const asOf = friends?.asOfLocal || null;
  const label = `BIO${asOf ? `  ·  as of ${asOf}` : ''}`;
  const inner = w - 16;
  doc.font('Helvetica').fontSize(7.8);
  const body = bio || (asOf ? 'No bio set.' : 'No profile snapshot yet.');
  const textH = Math.min(doc.heightOfString(body, { width: inner }), 52);
  const h = textH + 22;
  y = need(doc, h + 8, y);
  panel(doc, x, y, w, h);
  doc
    .font('Helvetica-Bold')
    .fontSize(6.2)
    .fillColor(C.brand)
    .text(label, x + 8, y + 6, { width: inner, lineBreak: false });
  doc
    .font('Helvetica')
    .fontSize(7.8)
    .fillColor(bio ? C.ink : C.muted)
    .text(body, x + 8, y + 15, { width: inner, height: 52, ellipsis: true });

  if (friends?.bioChanged && friends?.previousBio) {
    const before = clip(friends.previousBio.replace(/\s+/g, ' '), 130);
    doc
      .font('Helvetica-Oblique')
      .fontSize(6.4)
      .fillColor(C.muted)
      .text(`changed since ${friends.baselineLocal || 'yesterday'} · before: ${before}`, x + 8, y + h + 2, {
        width: inner,
      });
    return y + h + 12;
  }
  return y + h;
}

function friendsTable(doc, x, y, w, rows, { rowH = 12.6, fontSize = 6.8 } = {}) {
  const cols = [
    { label: 'Name', width: Math.round(w * 0.24) },
    { label: '@username', width: Math.round(w * 0.19) },
    { label: 'User id', width: Math.round(w * 0.13) },
    { label: 'At the snapshot', width: Math.round(w * 0.26) },
    { label: 'Profile link', width: 0 },
  ];
  cols[4].width = w - cols[0].width - cols[1].width - cols[2].width - cols[3].width;

  const colourOf = (s) => (s === 'added' ? C.added : s === 'removed' ? C.removed : C.muted);

  const drawHeader = (cy) => {
    doc.save();
    doc.rect(x, cy, w, 14).fill('#EEF2F7');
    doc.restore();
    let hx = x + 4;
    doc.font('Helvetica-Bold').fontSize(fontSize).fillColor(C.ink);
    for (const c of cols) {
      doc.text(c.label, hx, cy + 4, { width: c.width - 4, lineBreak: false });
      hx += c.width;
    }
    doc.strokeColor(C.rule).lineWidth(0.6).moveTo(x, cy + 14).lineTo(x + w, cy + 14).stroke();
    return cy + 14;
  };

  let cy = need(doc, 32, y);
  cy = drawHeader(cy);

  rows.forEach((r, i) => {
    if (cy + rowH > bottom(doc)) {
      newPage(doc);
      cy = drawHeader(y0(doc));
    }
    if (i % 2 === 1) {
      doc.save();
      doc.rect(x, cy, w, rowH).fill('#FAFBFD');
      doc.restore();
    }
    const colour = colourOf(r.status);
    let cx = x + 4;
    doc
      .font('Helvetica-Bold')
      .fontSize(fontSize)
      .fillColor(colour)
      .text(clip(String(r.d || r.n || '-'), 42), cx, cy + 3, { width: cols[0].width - 4, lineBreak: false });
    cx += cols[0].width;
    doc
      .font('Helvetica')
      .fontSize(fontSize)
      .fillColor(colour)
      .text(`@${clip(String(r.n || '-'), 30)}`, cx, cy + 3, {
        width: cols[1].width - 4,
        lineBreak: false,
        link: r.u || undefined,
      });
    cx += cols[1].width;
    doc.fillColor(colour).text(String(r.i ?? ''), cx, cy + 3, { width: cols[2].width - 4, lineBreak: false });
    cx += cols[2].width;
    doc
      .fillColor(presenceColour(r.s))
      .text(clip(presenceText(r), 34), cx, cy + 3, { width: cols[3].width - 4, lineBreak: false });
    cx += cols[3].width;
    doc
      .fillColor('#2563EB')
      .text(clip(String(r.u || '').replace('https://www.roblox.com', ''), 40), cx, cy + 3, {
        width: cols[4].width - 4,
        lineBreak: false,
        link: r.u || undefined,
      });
    cy += rowH;
  });

  doc.strokeColor(C.rule).lineWidth(0.6).moveTo(x, cy).lineTo(x + w, cy).stroke();
  return cy + 8;
}

function friendsSection(doc, x, y, w, friends, profile) {
  const fr = friends || {};
  const list = fr.friends || [];
  const added = fr.added || [];
  const removed = fr.removed || [];
  const count = fr.friendCount ?? (fr.friends ? list.length : null);
  const addedIds = new Set(added.map((f) => String(f.i)));

  y = sectionTitle(
    doc,
    `Friends${profile?.username ? ` · @${profile.username}` : ''}`,
    `Snapshot ${fr.asOfLocal ? `from ${fr.asOfLocal}` : 'not available'}${
      fr.comparable && fr.baselineLocal ? `, compared with ${fr.baselineLocal}` : ' (no earlier snapshot to compare)'
    }. Green = added, red = unfriended, grey = unchanged.`,
    y
  );

  if (fr.hidden && !list.length) {
    doc
      .font('Helvetica')
      .fontSize(7.6)
      .fillColor(C.muted)
      .text('The friend list is not public, so only the friend count is shown.', x, y, { width: w });
    y = doc.y + 6;
  }

  y = statCards(
    doc,
    x,
    y,
    w,
    [
      { label: 'Friends', value: String(count ?? '-'), note: fr.asOfLocal ? `as of ${fr.asOfLocal}` : 'no snapshot' },
      {
        label: 'Added',
        value: `+${added.length}`,
        note: fr.comparable ? 'since the previous snapshot' : 'nothing to compare',
        color: C.added,
      },
      {
        label: 'Unfriended',
        value: `-${removed.length}`,
        note: fr.comparable ? 'since the previous snapshot' : 'nothing to compare',
        color: C.removed,
      },
      {
        label: 'Net change',
        value: `${added.length - removed.length >= 0 ? '+' : ''}${added.length - removed.length}`,
        note: 'friends',
      },
    ],
    { perRow: 4, cardH: 40, gap: 8 }
  );
  y += 12;

  if (removed.length) {
    y = sectionTitle(
      doc,
      `Unfriended · ${removed.length}`,
      'No longer in the friend list at the time of this snapshot.',
      y
    );
    y = friendsTable(
      doc,
      x,
      y,
      w,
      removed.map((f) => ({ ...f, status: 'removed' }))
    );
    y += 8;
  }

  y = sectionTitle(
    doc,
    `All friends · ${list.length}`,
    added.length || removed.length ? 'Colours match the comparison above.' : '',
    y
  );
  return friendsTable(
    doc,
    x,
    y,
    w,
    list.map((f) => ({ ...f, status: addedIds.has(String(f.i)) ? 'added' : 'normal' }))
  );
}

function presenceColour(s) {
  if (s === 'ingame') return STATES.ingame.color;
  if (s === 'online') return STATES.online.color;
  if (s === 'studio') return STATES.studio.color;
  return C.muted;
}

function presenceText(f) {
  if (!f?.s) return 'no data';
  if (f.s === 'ingame') return f.g ? `In a game · ${f.g}` : 'In a game';
  if (f.s === 'studio') return 'In Studio';
  if (f.s === 'online') return 'Online';
  return 'Offline';
}

/** Second level heading inside a chapter: brand tick, title, right-hand stat. */
function subHeading(doc, text, right, y) {
  y = need(doc, 22, y);
  doc.save();
  doc.roundedRect(x0(doc), y + 1.5, 4, 8, 1).fill(C.brand);
  doc.restore();
  doc.font('Helvetica-Bold').fontSize(8.6).fillColor(C.ink).text(text, x0(doc) + 10, y + 0.5, {
    lineBreak: false,
  });
  if (right) {
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor(C.muted)
      .text(right, x0(doc), y + 2, { width: pageWidth(doc), align: 'right', lineBreak: false });
  }
  return y + 17;
}

/**
 * The friends half of the games chapter: the same presence bar as page 1, then
 * the places those friends were in, ranked by how many were in each.
 */
function friendsGamesChart(doc, x, y, w, games, { counts = {}, label = 'friends', total = null } = {}) {
  const split = {
    offline: counts.offline || 0,
    online: counts.online || 0,
    ingame: counts.ingame || 0,
    studio: counts.studio || 0,
  };
  // The list length, not the sum of states, so the sentence matches the header
  // even when Roblox leaves somebody out of the presence answer.
  const people = total ?? split.offline + split.online + split.ingame + split.studio;

  doc
    .font('Helvetica')
    .fontSize(7)
    .fillColor(C.muted)
    .text(`Where ${people} ${label} were at the snapshot`, x, y, { width: w });
  let cy = y + 11;
  cy = stackedShareBar(doc, x, cy, w, { ...split, unknown: counts.unknown || 0 }, { height: 14 });

  const bits = [
    ['ingame', `In a game ${split.ingame}`],
    ['online', `Online ${split.online}`],
    ['studio', `Studio ${split.studio}`],
    ['offline', `Offline ${split.offline}`],
  ];
  let lx = x;
  doc.font('Helvetica').fontSize(6.8);
  for (const [k, text] of bits) {
    doc.save();
    doc.roundedRect(lx, cy + 1.5, 6, 6, 1.5).fill(stateColor(k));
    doc.restore();
    doc.fillColor(C.ink).text(text, lx + 9, cy, { lineBreak: false });
    lx += 9 + doc.widthOfString(text) + 14;
  }
  cy += 17;

  if (!games.length) {
    doc
      .font('Helvetica')
      .fontSize(7.6)
      .fillColor(C.muted)
      .text('Nobody on this list was in a game at that moment.', x, cy + 2, { width: w });
    return cy + 18;
  }

  const maxPlayers = Math.max(1, ...games.map((g) => g.players));
  const labelW = Math.min(150, w * 0.38);
  const barMax = w - labelW - 72;
  games.slice(0, 8).forEach((g, i) => {
    const ry = cy + i * 15;
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor(C.ink)
      .text(clip(g.place, 34), x, ry + 2.5, { width: labelW - 6, lineBreak: false });
    const bw = Math.max(2, (g.players / maxPlayers) * barMax);
    doc.fillColor(stateColor('ingame')).roundedRect(x + labelW, ry + 2, bw, 9, 1.5).fill();
    doc
      .font('Helvetica')
      .fontSize(6.4)
      .fillColor(C.muted)
      .text(`${g.players} ${label === 'friends' ? 'friend' : 'person'}${g.players === 1 ? '' : 's'}`, x + labelW + bw + 5, ry + 3, {
        width: 66,
        lineBreak: false,
      });
  });
  return cy + Math.min(8, games.length) * 15;
}

function friendsGamesSection(doc, x, y, w, friends) {
  const fr = friends || {};
  const list = fr.friends || [];
  const counts = fr.counts || {};

  y = subHeading(
    doc,
    'The friends list',
    fr.asOfLocal
      ? `${counts.ingame || 0} in a game · ${counts.online || 0} online · ${counts.offline || 0} offline`
      : 'no snapshot yet',
    y
  );

  if (!list.length) {
    doc
      .font('Helvetica')
      .fontSize(7.8)
      .fillColor(C.muted)
      .text(
        fr.asOfLocal
          ? 'The friend list was not available at the last snapshot, so no friend games were recorded.'
          : 'No friend snapshot yet - the first one is taken just after midnight and before every manual report.',
        x,
        y,
        { width: w }
      );
    return doc.y + 10;
  }

  let yy = friendsGamesChart(doc, x, y, w, fr.games || [], { counts, total: list.length });

  // The bars say how many; this says who, so the page is not half empty below
  // them and the chapter answers the question on its own.
  const busy = list.filter((f) => f.s === 'ingame' || f.s === 'online' || f.s === 'studio');
  if (!busy.length) return yy;

  yy = need(doc, 96, yy);
  yy = subHeading(
    doc,
    'Who was where',
    `${busy.length} of ${list.length} were not offline at that moment`,
    yy
  );
  const cols = [
    { key: 'name', label: 'Name', width: w * 0.34, clip: 38 },
    { key: 'user', label: '@username', width: w * 0.25, clip: 32 },
    { key: 'state', label: 'At the snapshot', width: w * 0.23, clip: 26 },
    { key: 'where', label: 'Place', width: w * 0.18, clip: 40 },
  ];
  yy = table(
    doc,
    x,
    yy,
    w,
    cols,
    busy.map((f) => ({
      name: f.d || f.n || String(f.i),
      user: f.n ? `@${f.n}` : '',
      state: f.s === 'ingame' ? 'In a game' : f.s === 'studio' ? 'In Studio' : 'Online',
      where: f.s === 'ingame' ? f.g || '' : '',
    }))
  );
  return yy;
}

function pct(ms, totals) {
  const all = stateTotal(totals);
  if (!all) return '0%';
  return ((ms / all) * 100).toFixed(1) + '%';
}
function describeSession(s) {
  return `${STATES[s.state].label}${s.location ? ': ' + clip(s.location, 22) : ''}`;
}
function clip(s, n) {
  if (!s) return '';
  return s.length > n ? s.slice(0, n - 1) + '.' : s;
}

export { writeCsv, writeFriendsCsv, dayBreakdown };
