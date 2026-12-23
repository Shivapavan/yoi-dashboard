import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { loadLighthouseConfig } from '../scripts/lib/lighthouse-config.mjs'
import { fetchMetric } from '../scripts/fetch-2025-data.mjs'
import { fetchCardBreakdown } from '../scripts/fetch-card-breakdown.mjs'
import { fetchItemsForDay } from '../scripts/fetch-items-all-dates.mjs'

function configuredEnvironment() {
  return {
    LIGHTHOUSE_TOKEN: randomUUID(),
    LIGHTHOUSE_API_ORIGIN: 'https://lighthouse.invalid',
    LIGHTHOUSE_LOCATION_ID: '123',
    LIGHTHOUSE_MERCHANT_ID: '456',
  }
}

test('missing credentials and invalid origins fail without exposing values', () => {
  const environment = configuredEnvironment()
  assert.throws(() => loadLighthouseConfig({}, {}), /Set LIGHTHOUSE_TOKEN/)
  assert.throws(() => loadLighthouseConfig({}, { ...environment, LIGHTHOUSE_TOKEN: '' }), /Set LIGHTHOUSE_TOKEN/)
  const credentialOrigin = new URL(environment.LIGHTHOUSE_API_ORIGIN)
  credentialOrigin.username = randomUUID()
  credentialOrigin.password = randomUUID()
  for (const origin of ['http://lighthouse.invalid', credentialOrigin.href, 'https://lighthouse.invalid/path', 'https://lighthouse.invalid?value=1', 'invalid']) {
    assert.throws(() => loadLighthouseConfig({}, { ...environment, LIGHTHOUSE_API_ORIGIN: origin }), /LIGHTHOUSE_API_ORIGIN/)
  }
  assert.throws(() => loadLighthouseConfig({}, { ...environment, LIGHTHOUSE_TOKEN: environment.LIGHTHOUSE_TOKEN + '\nheader' }), /line breaks/)
  assert.throws(() => loadLighthouseConfig({ location: true }, { ...environment, LIGHTHOUSE_LOCATION_ID: '123&token=value' }), /positive integer/)
  assert.throws(() => loadLighthouseConfig({ merchant: true }, { ...environment, LIGHTHOUSE_MERCHANT_ID: '' }), /LIGHTHOUSE_MERCHANT_ID/)
})

test('financial imports send credentials only in headers and preserve totals', async context => {
  const configuration = loadLighthouseConfig({}, configuredEnvironment())
  context.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    assert.equal(url.origin, configuration.origin)
    assert.equal(url.searchParams.has('token'), false)
    assert.equal(url.href.includes(configuration.token), false)
    assert.equal(options.headers['x-access-token'], configuration.token)
    return Response.json({ 'gross-sales': [{ total: 100 }, { total: 50 }] })
  })
  assert.equal(await fetchMetric('gross-sales', '2025-01-01', '2025-01-02', configuration), 150)
})

test('card imports use the configured merchant and header authentication', async context => {
  const configuration = loadLighthouseConfig({ merchant: true }, configuredEnvironment())
  context.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    assert.equal(url.searchParams.get('merchantId'), configuration.merchantId)
    assert.equal(url.searchParams.has('token'), false)
    assert.equal(options.headers['x-access-token'], configuration.token)
    return Response.json({ batches: [{ AmtVisa: 1.25, AmtMasterCard: 2.5, TotalAmt: 3.75 }] })
  })
  const breakdown = await fetchCardBreakdown('2025-01-01', configuration)
  assert.equal(breakdown.visa, 1.25)
  assert.equal(breakdown.mastercard, 2.5)
  assert.equal(breakdown.total, 3.75)
})

test('item imports keep credentials out of URLs and preserve workbook parsing', async context => {
  const configuration = loadLighthouseConfig({ location: true }, configuredEnvironment())
  const XLSX = await import('xlsx')
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Item', 'Revenue Class', 'Department', 'Price', 'Qty', 'Cost', 'Cost%', 'Discounts', 'Average', 'Gross'],
    ['Synthetic item', '', '', 0, 2, 0, 0, 0, 0, 12.5],
  ]), 'Items')
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
  context.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    assert.equal(url.searchParams.get('locations[]'), configuration.locationId)
    assert.equal(url.searchParams.has('token'), false)
    assert.equal(url.href.includes(configuration.token), false)
    assert.equal(options.headers['x-access-token'], configuration.token)
    return new Response(buffer)
  })
  assert.deepEqual(await fetchItemsForDay('2025-01-01', configuration), [{ name: 'Synthetic item', qty: 2, revenue: 12.5 }])
})

test('provider failures do not overwrite importer output with fabricated records', async context => {
  const configuration = loadLighthouseConfig({ location: true, merchant: true }, configuredEnvironment())
  context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }))
  await assert.rejects(fetchMetric('gross-sales', '2025-01-01', '2025-01-02', configuration), /401/)
  await assert.rejects(fetchCardBreakdown('2025-01-01', configuration), /401/)
  await assert.rejects(fetchItemsForDay('2025-01-01', configuration), /401/)
})
