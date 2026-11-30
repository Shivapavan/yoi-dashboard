/**
 * Daily dashboard refresh script.
 * Uses a pre-fetched Lighthouse JWT (passed as first argument or TOKEN env var).
 * Updates data/dashboard.json with today's metrics, top items, and card breakdown.
 */
import { readFileSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import XLSX from 'xlsx'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')

const TOKEN = process.argv[2] || process.env.TOKEN || ''
if (!TOKEN) { process.stderr.write('Usage: node daily_refresh.mjs <token>\n'); process.exit(1) }

const BASE        = 'https://lighthouse-api.harbortouch.com'
const LOCATION_ID = Number(process.env.LIGHTHOUSE_LOCATION_ID) || 43141083
const MERCHANT_ID = process.env.LIGHTHOUSE_MERCHANT_ID         || '0022712560'

function centralTzOffset(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const dstStart = new Date(y, 2, 1)
  while (dstStart.getDay() !== 0) dstStart.setDate(dstStart.getDate() + 1)
  dstStart.setDate(dstStart.getDate() + 7) // 2nd Sunday of March
  const dstEnd = new Date(y, 10, 1)
  while (dstEnd.getDay() !== 0) dstEnd.setDate(dstEnd.getDate() + 1) // 1st Sunday of November
  return date >= dstStart && date < dstEnd ? '-05:00' : '-06:00'
}

function businessDayWindow(dateStr) {
  const offset = centralTzOffset(dateStr)
  const utcHours = offset === '-05:00' ? 5 : 6
  const [y, m, d] = dateStr.split('-').map(Number)
  const start = new Date(Date.UTC(y, m - 1, d,     utcHours + 4,  0,  0,   0))
  const end   = new Date(Date.UTC(y, m - 1, d + 1, utcHours + 3, 59, 59, 999))
  return { start: start.toISOString(), end: end.toISOString(), offset }
}

function round2(n) { return Math.round(n * 100) / 100 }

const HEADERS = {
  'x-access-token': TOKEN,
  'accept': 'application/json',
  'content-type': 'application/json;charset=UTF-8',
}

async function fetchMetric(metric, start, end) {
  try {
    const url = `${BASE}/api/v1/dashboard/financial-overview/${metric}?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
    const res = await fetch(url, { headers: HEADERS })
    if (!res.ok) {
      process.stderr.write(`fetchMetric ${metric}: HTTP ${res.status}\n`)
      return 0
    }
    const data = await res.json()
    const arr = data[metric] || data[Object.keys(data)[0]] || []
    return round2(arr.reduce((s, l) => s + (l.total || 0), 0))
  } catch (e) {
    process.stderr.write(`fetchMetric ${metric} error: ${e.message}\n`)
    return 0
  }
}

async function fetchTopItems(dateStr, nextDateStr, offset) {
  try {
    const start = encodeURIComponent(`${dateStr}T04:00:00${offset}`)
    const end   = encodeURIComponent(`${nextDateStr}T03:59:00${offset}`)
    const url = `${BASE}/api/v1/reports/echo-pro/xls/sales-summary-by-item-open-and-closed-tickets?start=${start}&end=${end}&locations[]=${LOCATION_ID}&token=${TOKEN}`
    const res = await fetch(url)
    if (!res.ok) {
      process.stderr.write(`fetchTopItems: HTTP ${res.status}\n`)
      return null
    }
    const buffer = Buffer.from(await res.arrayBuffer())
    const workbook = XLSX.read(buffer, { type: 'buffer' })
    const sheet = workbook.Sheets[workbook.SheetNames[0]]
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })

    // Find header row
    let headerIdx = rows.findIndex(r => r.some(c => /item/i.test(String(c))))
    if (headerIdx < 0) headerIdx = 0
    const headers = rows[headerIdx].map(c => String(c).toLowerCase())

    const nameIdx = headers.findIndex(h => /item|name|product/i.test(h))
    const qtyIdx  = headers.findIndex(h => /qty|quantity|count|sold/i.test(h))
    const revIdx  = headers.findIndex(h => /revenue|sales|amount|total/i.test(h))

    const items = []
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const row = rows[i]
      const name = String(row[nameIdx] ?? '').trim()
      if (!name || /^total/i.test(name)) continue
      const qty = parseFloat(String(row[qtyIdx] ?? '0').replace(/[^0-9.-]/g, '')) || 0
      const revenue = round2(parseFloat(String(row[revIdx] ?? '0').replace(/[^0-9.-]/g, '')) || 0)
      if (qty === 0 || revenue === 0) continue
      items.push({ name, qty, revenue })
    }

    items.sort((a, b) => b.revenue - a.revenue)
    return items
  } catch (e) {
    process.stderr.write(`fetchTopItems error: ${e.message}\n`)
    return null
  }
}

async function fetchCardBreakdown(dateStr) {
  try {
    const offset = centralTzOffset(dateStr)
    const [y, m, d] = dateStr.split('-').map(Number)
    const nextDate = new Date(Date.UTC(y, m - 1, d + 1))
    const nextStr = nextDate.toISOString().split('T')[0]
    // Batch details settle next day — fetch yesterday's settlement window
    const start = `${dateStr}T05:00:00.000Z`
    const end   = `${nextStr}T04:59:59.999Z`
    const url = `${BASE}/api/v1/dashboard/processing/batch-detail?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&merchantId=${MERCHANT_ID}`
    const res = await fetch(url, { headers: HEADERS })
    if (!res.ok) {
      process.stderr.write(`fetchCardBreakdown: HTTP ${res.status}\n`)
      return null
    }
    const data = await res.json()
    const batches = data.batches || data.data || (Array.isArray(data) ? data : [])
    let visa = 0, mastercard = 0, amex = 0, discover = 0, debit = 0, ebt = 0, returns = 0
    for (const b of batches) {
      visa       += parseFloat(b.AmtVisa       ?? b.visa       ?? 0) || 0
      mastercard += parseFloat(b.AmtMasterCard ?? b.mastercard ?? 0) || 0
      amex       += parseFloat(b.AmtAmex       ?? b.amex       ?? 0) || 0
      discover   += parseFloat(b.AmtDiscover   ?? b.discover   ?? 0) || 0
      debit      += parseFloat(b.AmtDebit      ?? b.debit      ?? 0) || 0
      ebt        += parseFloat(b.AmtEBT        ?? b.ebt        ?? 0) || 0
      returns    += parseFloat(b.AmtReturns    ?? b.returns     ?? 0) || 0
    }
    return {
      visa:       round2(visa),
      mastercard: round2(mastercard),
      amex:       round2(amex),
      discover:   round2(discover),
      debit:      round2(debit),
      ebt:        round2(ebt),
      returns:    round2(returns),
    }
  } catch (e) {
    process.stderr.write(`fetchCardBreakdown error: ${e.message}\n`)
    return null
  }
}

function chicagoNow() {
  return new Date().toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    month: 'numeric', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true
  }).replace(',', '') + ' CST'
}

// ── Main ─────────────────────────────────────────────────────────────────────

const TODAY = '2026-11-30'
const { start, end, offset } = businessDayWindow(TODAY)
const [y, m, d] = TODAY.split('-').map(Number)
const NEXT_DATE = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().split('T')[0]
// Yesterday for card breakdown
const YESTERDAY = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().split('T')[0]

process.stderr.write(`=== YOI Daily Refresh: ${TODAY} ===\n`)
process.stderr.write(`Business day window: ${start} → ${end}\n`)

process.stderr.write('Fetching metrics...\n')
const METRICS = ['gross-sales', 'net-sales', 'taxes', 'discounts', 'voids', 'cash-payments', 'credit-card-payments', 'open-tickets']
const values = await Promise.all(METRICS.map(m => fetchMetric(m, start, end)))
const [grossSales, netSales, taxes, discounts, voids, cashPayments, creditCard, openTickets] = values

process.stderr.write(`  gross-sales: $${grossSales}, net-sales: $${netSales}, taxes: $${taxes}\n`)
process.stderr.write(`  discounts: $${discounts}, voids: $${voids}, cash: $${cashPayments}, cc: $${creditCard}\n`)
process.stderr.write(`  open-tickets: ${openTickets}\n`)

if (grossSales === 0 && netSales === 0) {
  process.stderr.write('WARNING: All metrics are 0 — Lighthouse may not have data yet for today.\n')
  process.stderr.write('Will update the entry with zeros (day may still be in progress).\n')
}

process.stderr.write('Fetching top items...\n')
const topItems = await fetchTopItems(TODAY, NEXT_DATE, offset)
process.stderr.write(`  Got ${topItems?.length ?? 0} items\n`)

process.stderr.write('Fetching card breakdown for yesterday...\n')
const cardBreakdown = await fetchCardBreakdown(TODAY)
process.stderr.write(`  Card breakdown: ${JSON.stringify(cardBreakdown)}\n`)

// ── Update dashboard.json ─────────────────────────────────────────────────
const jsonPath = join(ROOT, 'data', 'dashboard.json')
const data = JSON.parse(readFileSync(jsonPath, 'utf8'))

// Update top-level fields
data.businessDay  = TODAY
data.lastUpdated  = chicagoNow()
data.grossSales   = grossSales
data.netSales     = netSales
data.taxes        = taxes
data.discounts    = discounts
data.voids        = voids
data.cashPayments = cashPayments
data.creditCard   = creditCard
data.openTickets  = openTickets
data.eod = { grossSales, netSales, taxes, discounts, voids, cashPayments, creditCardPayments: creditCard, openTickets }
data.businessDayWindow = { start, end }
data.disputesScannedAt = new Date().toISOString()

// Update history entry for today
const todayIdx = data.history.findIndex(h => h.date === TODAY)
const todayEntry = {
  date: TODAY,
  grossSales,
  netSales,
  taxes,
  discounts,
  voids,
  cashPayments,
  creditCard,
  openTickets,
  doordash: 0,
  stOnline: 0,
  uberEats: 0,
}
if (todayIdx >= 0) {
  // Keep existing doordash/online fields if they have data
  const existing = data.history[todayIdx]
  if (existing.doordash > 0) todayEntry.doordash = existing.doordash
  if (existing.stOnline > 0) todayEntry.stOnline = existing.stOnline
  if (existing.uberEats > 0) todayEntry.uberEats = existing.uberEats
  if (existing.cardBreakdown) todayEntry.cardBreakdown = existing.cardBreakdown
  data.history[todayIdx] = todayEntry
} else {
  data.history.push(todayEntry)
  data.history.sort((a, b) => a.date.localeCompare(b.date))
}

// Update yesterday's card breakdown in history
if (cardBreakdown) {
  const yestIdx = data.history.findIndex(h => h.date === YESTERDAY)
  if (yestIdx >= 0) {
    data.history[yestIdx].cardBreakdown = cardBreakdown
    process.stderr.write(`  Updated card breakdown for ${YESTERDAY}\n`)
  }
}

// Update itemsByDay for today
if (topItems && topItems.length > 0) {
  const itemsIdx = data.itemsByDay?.findIndex(e => e.date === TODAY) ?? -1
  const newEntry = { date: TODAY, items: topItems }
  if (!data.itemsByDay) data.itemsByDay = []
  if (itemsIdx >= 0) {
    data.itemsByDay[itemsIdx] = newEntry
  } else {
    data.itemsByDay.push(newEntry)
    data.itemsByDay.sort((a, b) => a.date.localeCompare(b.date))
  }
  process.stderr.write(`  Updated ${topItems.length} items for ${TODAY}\n`)
}

// Write back
writeFileSync(jsonPath, JSON.stringify(data, null, 2) + '\n', 'utf8')
process.stderr.write(`=== dashboard.json updated ===\n`)

// Print summary to stdout
console.log(JSON.stringify({
  date: TODAY,
  grossSales, netSales, taxes, discounts, voids, cashPayments, creditCard, openTickets,
  items: topItems?.length ?? 0,
  cardBreakdown,
}, null, 2))
