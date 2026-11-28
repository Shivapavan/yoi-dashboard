const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const TOKEN = process.argv[2];
if (!TOKEN) { console.error('Usage: node fetch_data.cjs <TOKEN>'); process.exit(1); }

const BASE = 'https://lighthouse-api.harbortouch.com';
const LOCATION_ID = Number(process.env.LIGHTHOUSE_LOCATION_ID) || 43141083;
const MERCHANT_ID = process.env.LIGHTHOUSE_MERCHANT_ID || '0022712560';

// Compute TODAY as the current business day (4AM CST/CDT boundary)
function getBusinessDate() {
  const now = new Date();
  // CST = UTC-6; CDT = UTC-5. After Nov 1 = CST. Approximate with fixed -6 for winter.
  const cstOffset = -6;
  const cst = new Date(now.getTime() + cstOffset * 3600000);
  if (cst.getUTCHours() < 4) cst.setUTCDate(cst.getUTCDate() - 1);
  return cst.toISOString().slice(0, 10);
}

function getYesterday(dateStr) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function businessWindow(dateStr) {
  // Nov after Nov 1 → CST = UTC-6; 4AM CST = 10AM UTC
  const utcOffset = 10; // hours into UTC day that 4AM CST starts
  const [y, m, d] = dateStr.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d, utcOffset, 0, 0, 0));
  const end   = new Date(Date.UTC(y, m - 1, d + 1, utcOffset - 1, 59, 59, 999));
  return { start: start.toISOString(), end: end.toISOString() };
}

const TODAY = getBusinessDate();
const YESTERDAY = getYesterday(TODAY);

const { start: TODAY_START, end: TODAY_END }  = businessWindow(TODAY);
const { start: YEST_START,  end: YEST_END  }  = businessWindow(YESTERDAY);

const headers = {
  'x-access-token': TOKEN,
  'accept': 'application/json',
  'content-type': 'application/json;charset=UTF-8',
};

async function fetchMetric(metric, start, end) {
  const url = `${BASE}/api/v1/dashboard/financial-overview/${metric}?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
  const res = await fetch(url, { headers });
  if (!res.ok) { console.error(`${metric}: HTTP ${res.status}`); return 0; }
  const data = await res.json();
  const arr = data[metric] || data[Object.keys(data)[0]] || [];
  return arr.reduce((s, l) => s + (l.total || 0), 0);
}

async function fetchAllMetrics(start, end) {
  const METRICS = ['gross-sales', 'net-sales', 'taxes', 'discounts', 'voids', 'cash-payments', 'credit-card-payments', 'open-tickets'];
  const values = await Promise.all(METRICS.map(m => fetchMetric(m, start, end)));
  const [grossSales, netSales, taxes, discounts, voids, cashPayments, creditCard, openTickets] = values;
  return { grossSales, netSales, taxes, discounts, voids, cashPayments, creditCard, openTickets };
}

async function fetchItems(startIso, endIso) {
  const url = `${BASE}/api/v1/reports/echo-pro/xls/sales-summary-by-item-open-and-closed-tickets?start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}&locations%5B%5D=${LOCATION_ID}&token=${TOKEN}`;
  const res = await fetch(url);
  if (!res.ok) { console.error(`items: HTTP ${res.status}`); return null; }
  const buffer = Buffer.from(await res.arrayBuffer());
  const wb = XLSX.read(buffer);
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
  const items = rows.slice(1)
    .filter(r => r[0] && typeof r[0] === 'string' && !r[0].startsWith('Total'))
    .map(r => ({ name: r[0].trim(), qty: Number(r[4]) || 0, revenue: +(Number(r[9]) || 0).toFixed(2) }))
    .filter(it => it.qty > 0 && it.revenue > 0)
    .sort((a, b) => b.revenue - a.revenue);
  return items.length ? items : null;
}

async function fetchCardBreakdown(batchStart, batchEnd) {
  const url = `${BASE}/api/v1/dashboard/processing/batch-detail?start=${encodeURIComponent(batchStart)}&end=${encodeURIComponent(batchEnd)}&merchantId=${MERCHANT_ID}`;
  const res = await fetch(url, { headers });
  if (!res.ok) { console.error(`batch: HTTP ${res.status}`); return null; }
  const data = await res.json();
  const batches = data.batches || [];
  if (!batches.length) { console.error('batch: no batches'); return null; }
  return {
    visa:       +batches.reduce((s, b) => s + (b.AmtVisa || 0), 0).toFixed(2),
    mastercard: +batches.reduce((s, b) => s + (b.AmtMasterCard || 0), 0).toFixed(2),
    amex:       +batches.reduce((s, b) => s + (b.AmtAmex || 0), 0).toFixed(2),
    discover:   +batches.reduce((s, b) => s + (b.AmtDiscover || 0), 0).toFixed(2),
    debit:      +batches.reduce((s, b) => s + (b.AmtDebit || 0), 0).toFixed(2),
    ebt:        +batches.reduce((s, b) => s + (b.AmtEBT || 0), 0).toFixed(2),
    returns:    +batches.reduce((s, b) => s + (b.AmtReturns || 0), 0).toFixed(2),
    total:      +batches.reduce((s, b) => s + (b.TotalAmt || 0), 0).toFixed(2),
  };
}

function round2(n) { return Math.round(n * 100) / 100; }

async function main() {
  const dashPath = path.join(__dirname, '..', 'data', 'dashboard.json');
  const dash = JSON.parse(fs.readFileSync(dashPath, 'utf8'));

  // ── 1. Fetch yesterday's metrics (backfill — stored as all zeros)
  console.log(`Fetching metrics for ${YESTERDAY}...`);
  const yesterdayMetrics = await fetchAllMetrics(YEST_START, YEST_END);
  console.log('Yesterday metrics:', yesterdayMetrics);

  const yIdx = dash.history.findIndex(e => e.date === YESTERDAY);
  if (yIdx >= 0) {
    const existing = dash.history[yIdx];
    if (yesterdayMetrics.grossSales > (existing.grossSales || 0)) {
      Object.assign(existing, yesterdayMetrics);
      console.log(`Updated yesterday (${YESTERDAY}) history entry`);
    } else {
      console.log(`Yesterday stored (${existing.grossSales}) >= live (${yesterdayMetrics.grossSales}), keeping stored`);
    }
  } else {
    dash.history.push({ date: YESTERDAY, ...yesterdayMetrics });
    console.log(`Added yesterday (${YESTERDAY}) history entry`);
  }

  // ── 2. Fetch yesterday's items
  console.log(`Fetching items for ${YESTERDAY}...`);
  const yesterdayItems = await fetchItems(YEST_START.replace('Z', '-00:00'), YEST_END.replace('59.999Z', '00-00:00'));
  console.log(`Yesterday items: ${yesterdayItems ? yesterdayItems.length : 0}`);
  if (yesterdayItems && yesterdayItems.length > 0) {
    if (!dash.itemsByDay) dash.itemsByDay = [];
    const iIdx = dash.itemsByDay.findIndex(e => e.date === YESTERDAY);
    if (iIdx >= 0) {
      dash.itemsByDay[iIdx] = { date: YESTERDAY, items: yesterdayItems };
    } else {
      dash.itemsByDay.push({ date: YESTERDAY, items: yesterdayItems });
    }
    console.log('Updated yesterday itemsByDay');
  }

  // ── 3. Fetch today's metrics
  console.log(`Fetching metrics for ${TODAY}...`);
  const todayMetrics = await fetchAllMetrics(TODAY_START, TODAY_END);
  console.log('Today metrics:', todayMetrics);

  const tIdx = dash.history.findIndex(e => e.date === TODAY);
  const todayEntry = { date: TODAY, ...todayMetrics };
  if (tIdx >= 0) {
    const existing = dash.history[tIdx];
    if (todayMetrics.grossSales >= (existing.grossSales || 0)) {
      Object.assign(existing, todayEntry);
    }
  } else {
    dash.history.push(todayEntry);
  }
  console.log(`Updated today (${TODAY}) history entry`);

  // ── 4. Fetch today's items
  console.log(`Fetching items for ${TODAY}...`);
  const todayItems = await fetchItems(TODAY_START.replace('Z', '-00:00'), TODAY_END.replace('59.999Z', '00-00:00'));
  console.log(`Today items: ${todayItems ? todayItems.length : 0}`);
  if (todayItems && todayItems.length > 0) {
    if (!dash.itemsByDay) dash.itemsByDay = [];
    const iIdx = dash.itemsByDay.findIndex(e => e.date === TODAY);
    if (iIdx >= 0) {
      dash.itemsByDay[iIdx] = { date: TODAY, items: todayItems };
    } else {
      dash.itemsByDay.push({ date: TODAY, items: todayItems });
    }
    console.log('Updated today itemsByDay');
  }

  // ── 5. Card breakdown: yesterday's batches settle today
  console.log(`Fetching card breakdown for ${YESTERDAY} batches...`);
  // Batch window: today 5AM UTC → tomorrow 4:59AM UTC (batches settle the morning after the business day)
  const [ty, tm, td] = TODAY.split('-').map(Number);
  const batchStart = new Date(Date.UTC(ty, tm - 1, td, 5, 0, 0, 0)).toISOString();
  const batchEnd   = new Date(Date.UTC(ty, tm - 1, td + 1, 4, 59, 59, 999)).toISOString();
  const cardBreakdown = await fetchCardBreakdown(batchStart, batchEnd);
  console.log('Card breakdown:', cardBreakdown);
  if (cardBreakdown) {
    const yh = dash.history.find(e => e.date === YESTERDAY);
    if (yh) {
      yh.cardBreakdown = cardBreakdown;
      console.log(`Updated cardBreakdown on ${YESTERDAY}`);
    }
  }

  // ── 6. Update top-level metadata
  // Format time as CST
  const nowUTC = new Date();
  const cstOffset = -6;
  const cstHour = (nowUTC.getUTCHours() + 24 + cstOffset) % 24;
  const cstMin = nowUTC.getUTCMinutes();
  const ampm = cstHour >= 12 ? 'PM' : 'AM';
  const h12 = cstHour % 12 || 12;
  const minStr = String(cstMin).padStart(2, '0');
  const timeStr = `${h12}:${minStr} ${ampm} CST`;

  dash.businessDay = TODAY;
  dash.lastUpdated = `${TODAY.replace(/-/g, '/')} ${timeStr}`;
  dash.disputesScannedAt = nowUTC.toISOString();

  fs.writeFileSync(dashPath, JSON.stringify(dash, null, 2));
  console.log('\ndashboard.json updated successfully');
  console.log(`lastUpdated: ${dash.lastUpdated}`);

  // Summary
  const yEntry = dash.history.find(e => e.date === YESTERDAY);
  const tEntry = dash.history.find(e => e.date === TODAY);
  console.log(`\nSummary:`);
  console.log(`  ${YESTERDAY}: grossSales=$${yEntry?.grossSales || 0}, netSales=$${yEntry?.netSales || 0}`);
  console.log(`  ${TODAY}: grossSales=$${tEntry?.grossSales || 0}, netSales=$${tEntry?.netSales || 0}`);
}

main().catch(err => { console.error('FATAL:', err); process.exit(1); });
