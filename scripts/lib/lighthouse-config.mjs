function requiredEnvironmentValue(name, environment) {
  const value = environment[name]?.trim()
  if (!value) throw new Error(`Set ${name} before running the Lighthouse importer.`)
  if (/[\r\n]/.test(value)) throw new Error(`${name} must not contain line breaks.`)
  return value
}

export function loadLighthouseConfig(options = {}, environment = process.env) {
  const token = requiredEnvironmentValue('LIGHTHOUSE_TOKEN', environment)
  const configuredOrigin = requiredEnvironmentValue('LIGHTHOUSE_API_ORIGIN', environment)
  let parsedOrigin
  try {
    parsedOrigin = new URL(configuredOrigin)
  } catch {
    throw new Error('LIGHTHOUSE_API_ORIGIN must be an HTTPS origin.')
  }
  if (parsedOrigin.protocol !== 'https:' || parsedOrigin.username || parsedOrigin.password || parsedOrigin.pathname !== '/' || parsedOrigin.search || parsedOrigin.hash) {
    throw new Error('LIGHTHOUSE_API_ORIGIN must be an HTTPS origin without credentials, a path, or query parameters.')
  }
  const configuration = { token, origin: parsedOrigin.origin }
  if (options.merchant) configuration.merchantId = requiredEnvironmentValue('LIGHTHOUSE_MERCHANT_ID', environment)
  if (options.location) {
    const locationId = requiredEnvironmentValue('LIGHTHOUSE_LOCATION_ID', environment)
    if (!/^[1-9]\d*$/.test(locationId)) throw new Error('LIGHTHOUSE_LOCATION_ID must be a positive integer.')
    configuration.locationId = locationId
  }
  return configuration
}

export function lighthouseHeaders(token) {
  return { 'x-access-token': token, accept: 'application/json' }
}
