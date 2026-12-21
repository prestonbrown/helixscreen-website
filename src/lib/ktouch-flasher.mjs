// The /flash/ page's USB side: one serial connection that reads what the K-Touch
// runs, then writes the chosen build and checks every part by MD5. Browser only
// (Web Serial); the decisions live in ktouch-detect.mjs.
import { ESPLoader, Transport } from 'esptool-js';
import SparkMD5 from 'spark-md5';
import {
  PARTITION_TABLE_OFFSET,
  PARTITION_TABLE_SIZE,
  APP_DESC_OFFSET,
  APP_DESC_SIZE,
  parsePartitionTable,
  appPartitions,
  classify,
} from './ktouch-detect.mjs';

// The rate the command-line install in the guide uses; the K-Touch's CH340 holds it.
const BAUD = 460800;
const EXPECTED_CHIP = 'ESP32-S3';

export const serialSupported = () => typeof navigator !== 'undefined' && 'serial' in navigator;

/**
 * Opens the panel's port and syncs with the ROM bootloader: @p port when given
 * (one the browser already granted), else the one the person picks. @p log
 * receives esptool's progress lines. Returns a session { loader, transport, port }
 * for readPanel / install / resetIntoApp / close. Throws when the chip is not an
 * ESP32-S3.
 */
export async function connect(log, port = null) {
  port ??= await navigator.serial.requestPort();
  const transport = new Transport(port, false);
  const terminal = { clean() {}, writeLine: (l) => log(l), write: (l) => log(l) };
  const loader = new ESPLoader({ transport, baudrate: BAUD, terminal });
  try {
    await loader.main();
  } catch (e) {
    await transport.disconnect().catch(() => {});
    throw e;
  }
  const chip = loader.chip.CHIP_NAME;
  if (chip !== EXPECTED_CHIP) {
    await transport.disconnect().catch(() => {});
    throw new Error(`this board is an ${chip}, not the K-Touch's ${EXPECTED_CHIP}`);
  }
  return { loader, transport, port };
}

/** Reads the partition table, otadata and app headers, and classifies the panel. */
export async function readPanel({ loader }) {
  const table = parsePartitionTable(await loader.readFlash(PARTITION_TABLE_OFFSET, PARTITION_TABLE_SIZE));
  if (!table) return classify({ table: null, otadata: null, apps: {} });
  const ota = table.find((p) => p.type === 1 && p.subtype === 0);
  const otadata = ota ? await loader.readFlash(ota.offset, Math.min(ota.size, 0x2000)) : null;
  const apps = {};
  for (const p of appPartitions(table)) {
    apps[p.name] = await loader.readFlash(p.offset, APP_DESC_OFFSET + APP_DESC_SIZE);
  }
  return classify({ table, otadata, apps });
}

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Downloads the parts @p manifestUrl names and writes them, erasing the whole
 * chip first when @p erase. @p progress(done, total) counts bytes over all parts.
 * The panel is reset into the new firmware afterward.
 */
export async function install({ loader }, manifestUrl, erase, progress) {
  const manifest = await (await fetch(manifestUrl)).json();
  const base = new URL(manifestUrl, location.href);
  const parts = manifest.builds[0].parts;
  const fileArray = [];
  for (const p of parts) fileArray.push({ address: p.offset, data: await fetchBytes(new URL(p.path, base)) });
  const sizes = fileArray.map((f) => f.data.length);
  const total = sizes.reduce((a, b) => a + b, 0);
  const before = (i) => sizes.slice(0, i).reduce((a, b) => a + b, 0);
  await loader.writeFlash({
    fileArray,
    flashMode: 'keep',
    flashFreq: 'keep',
    flashSize: 'keep',
    eraseAll: erase,
    compress: true,
    reportProgress: (i, written, size) => progress(before(i) + Math.round((written / size) * sizes[i]), total),
    calculateMD5Hash: (image) => SparkMD5.ArrayBuffer.hash(image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength)),
  });
  await resetIntoApp({ loader });
}

/**
 * Restarts the panel into its firmware: IO0 high (DTR off), then a pulse on EN
 * through RTS. esptool-js's own hard_reset only drops RTS, which on the K-Touch's
 * CH340 is already low after connecting, so it leaves the chip in the flasher.
 */
export async function resetIntoApp({ loader }) {
  const t = loader.transport;
  await t.setDTR(false);
  await t.setRTS(true);
  await new Promise((r) => setTimeout(r, 100));
  await t.setRTS(false);
}

export async function close({ transport }) {
  await transport.disconnect().catch(() => {});
}
