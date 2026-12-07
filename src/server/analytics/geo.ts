import { access } from 'node:fs/promises'
import maxmind, { type CountryResponse } from 'maxmind'
import { logFailure } from '../errors'

export type CountryLookup = (address: string) => string | null

const unavailable: CountryLookup = () => null
/** Whether a lookup can name countries, so the dashboard can say why they are missing. */
export const canLocate = (lookup: CountryLookup) => lookup !== unavailable

/**
 * Open a MaxMind-format country database such as DB-IP Lite. Without one, every visitor's
 * country is unknown; counting continues.
 */
export async function openCountryLookup(path: string | null): Promise<CountryLookup> {
  if (!path) return unavailable
  try {
    await access(path)
    const reader = await maxmind.open<CountryResponse>(path)
    return (address) => {
      if (!address) return null
      try {
        const code = reader.get(address)?.country?.iso_code
        return code && /^[A-Z]{2}$/.test(code) ? code : null
      } catch { return null }
    }
  } catch (error) {
    logFailure('geoip_unavailable', error)
    return unavailable
  }
}
