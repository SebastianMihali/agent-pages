import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { Reader } from 'maxmind'

// Downloads the free DB-IP Lite country database (CC BY 4.0, https://db-ip.com) used to
// derive visitor countries. DB-IP publishes one file per month; early in a month the
// current file may not exist yet, so the previous month is the fallback.
if (process.argv.length !== 3) {
  console.error('Usage: node scripts/download-geoip.ts <output.mmdb>')
  process.exit(1)
}
const output = resolve(process.argv[2]!)
const now = new Date()
const months = [0, 1].map((back) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7))

let database: Buffer | undefined
for (const month of months) {
  const url = `https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) { console.error(`${url}: HTTP ${response.status}`); continue }
  database = gunzipSync(Buffer.from(await response.arrayBuffer()))
  console.error(`Downloaded ${url}`)
  break
}
if (!database) throw new Error('No DB-IP country database could be downloaded')

// Reject anything that is not a readable country database before replacing the current file.
const reader = new Reader(database)
if (!/country/i.test(reader.metadata.databaseType)) throw new Error(`Unexpected database type: ${reader.metadata.databaseType}`)
if (reader.get('8.8.8.8') === null) throw new Error('The country database returned no data for a known address')

await mkdir(dirname(output), { recursive: true })
const temporary = `${output}.download`
try {
  await writeFile(temporary, database)
  await rename(temporary, output)
} finally { await rm(temporary, { force: true }) }
console.error(`Saved ${output}`)
