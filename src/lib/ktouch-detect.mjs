// Reads what a K-Touch's flash holds, from the few kilobytes the /flash/ page reads
// over USB before it installs: the partition table, otadata and the app descriptor
// at the start of each app partition. Pure functions over bytes, so they run the
// same in the browser and under node --test.

export const PARTITION_TABLE_OFFSET = 0x8000;
export const PARTITION_TABLE_SIZE = 0xc00;
// The app descriptor follows the 24-byte image header and the first 8-byte segment header.
export const APP_DESC_OFFSET = 0x20;
export const APP_DESC_SIZE = 0x100;
const APP_DESC_MAGIC = 0xabcd5432;
const IMAGE_MAGIC = 0xe9;
const OTA_SELECT_SIZE = 0x20;
const SECTOR = 0x1000;

const HELIX_APP = 'helixscreen_esp32';
const HELIX_RECOVERY = 'helixscreen_recovery';

const u32 = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const cstr = (b, at, len) => {
  let end = at;
  while (end < at + len && b[end] !== 0) end++;
  return new TextDecoder().decode(b.subarray(at, end));
};

/**
 * The entries of an ESP-IDF partition table: { name, type, subtype, offset, size },
 * type 0 for apps and 1 for data. Returns null when @p bytes hold no table (an
 * erased chip, or firmware that keeps its table elsewhere).
 */
export function parsePartitionTable(bytes) {
  const entries = [];
  for (let at = 0; at + 32 <= bytes.length; at += 32) {
    if (bytes[at] !== 0xaa || bytes[at + 1] !== 0x50) break;
    entries.push({
      type: bytes[at + 2],
      subtype: bytes[at + 3],
      offset: u32(bytes, at + 4),
      size: u32(bytes, at + 8),
      name: cstr(bytes, at + 12, 16),
    });
  }
  return entries.length ? entries : null;
}

/** The app descriptor at the start of an image: { project, version, date, time }, or null. */
export function parseAppDesc(bytes) {
  if (bytes.length < APP_DESC_OFFSET + 0x70 || bytes[0] !== IMAGE_MAGIC) return null;
  const d = APP_DESC_OFFSET;
  if (u32(bytes, d) !== APP_DESC_MAGIC) return null;
  return {
    version: cstr(bytes, d + 0x10, 32),
    project: cstr(bytes, d + 0x30, 32),
    time: cstr(bytes, d + 0x50, 16),
    date: cstr(bytes, d + 0x60, 16),
  };
}

// The bootloader's CRC over an otadata entry's sequence number: the ROM's crc32_le
// seeded with 0xffffffff, which is the zlib CRC-32 with its register started at 0.
function otaSeqCrc(seqBytes) {
  let crc = 0;
  for (const byte of seqBytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}

/**
 * The app partition the bootloader starts, by its rule: the otadata entry with the
 * highest valid sequence number picks ota_<(seq - 1) % count>; with no valid entry
 * it is `factory`, or ota_0 when there is none. @p otadata is the whole otadata
 * partition (two sectors, one entry at the start of each).
 */
export function bootPartition(table, otadata) {
  const otaApps = table
    .filter((p) => p.type === 0 && p.subtype >= 0x10 && p.subtype < 0x20)
    .sort((a, b) => a.subtype - b.subtype);
  const factory = table.find((p) => p.type === 0 && p.subtype === 0);
  let best = 0;
  for (const at of [0, SECTOR]) {
    if (!otadata || otadata.length < at + OTA_SELECT_SIZE) continue;
    const seq = u32(otadata, at);
    const state = u32(otadata, at + 24);
    // ESP_OTA_IMG_INVALID (3) and ESP_OTA_IMG_ABORTED (4) are skipped by the bootloader.
    if (seq === 0xffffffff || state === 3 || state === 4) continue;
    if (u32(otadata, at + 28) !== otaSeqCrc(otadata.subarray(at, at + 4))) continue;
    best = Math.max(best, seq);
  }
  if (best > 0 && otaApps.length) return otaApps[(best - 1) % otaApps.length];
  return factory ?? otaApps[0] ?? null;
}

/**
 * What the panel runs, from @p read: { table, otadata, apps }, where apps maps a
 * partition name to the first APP_DESC_OFFSET + APP_DESC_SIZE bytes of it.
 * Returns one of
 *   { kind: 'empty' }                        nothing readable: an erased chip
 *   { kind: 'other', project }               firmware that is not HelixScreen (stock)
 *   { kind: 'helixscreen', version, layout } layout 'ota' (1.1) or 'recovery' (1.2 on)
 *   { kind: 'unfinished', version }          HelixScreen recovery with no app beside it
 */
export function classify({ table, otadata, apps }) {
  if (!table) return { kind: 'empty' };
  const descOf = (p) => (p && apps[p.name] ? parseAppDesc(apps[p.name]) : null);
  const factory = table.find((p) => p.type === 0 && p.subtype === 0);
  const recovery = descOf(factory)?.project === HELIX_RECOVERY ? descOf(factory) : null;
  const layout = recovery ? 'recovery' : 'ota';
  const boot = bootPartition(table, otadata);
  // With a recovery app, otadata is blank after a USB flash and recovery hands over
  // to ota_0, so ota_0 is what the panel runs.
  const runs = recovery ? table.find((p) => p.name === 'ota_0') : boot;
  const app = descOf(runs);
  if (app?.project === HELIX_APP) return { kind: 'helixscreen', version: normalizeVersion(app.version), layout };
  if (recovery) return { kind: 'unfinished', version: normalizeVersion(recovery.version) };
  const any = descOf(boot) ?? table.map(descOf).find(Boolean);
  if (!any) return { kind: 'empty' };
  return { kind: 'other', project: any.project };
}

/** Versions carry a leading v on the page and in release tags; the recovery app's has none. */
export function normalizeVersion(v) {
  return /^\d+\.\d+\.\d+/.test(v) ? `v${v}` : v;
}

/** The channel a release version belongs to, or null for a dev build (a git hash). */
export function channelOf(version) {
  const m = String(version).match(/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  return m[1] ? 'beta' : 'stable';
}

/** The partitions whose first bytes classify() needs: every app partition. */
export function appPartitions(table) {
  return (table ?? []).filter((p) => p.type === 0);
}

/**
 * What to preselect for a panel in state @p found, given the @p channels the page
 * serves ({ channel, version }, stable first) and @p compare (compareTags).
 * Returns { channel, erase, status }, status being one of
 *   'first-install'  empty or stock: erase, newest stable
 *   'finish-install' recovery is there but the app is not: same channel, keep settings
 *   'update'         a newer build exists on the channel the panel follows
 *   'current'        the panel already runs the newest build of its channel
 *   'ahead'          the panel runs a release newer than any build served
 *   'dev'            the panel runs a dev build: beta when it has the recovery
 *                    layout beta uses and beta is served, else the first channel
 */
export function recommend(found, channels, compare) {
  const first = channels[0]?.channel ?? 'stable';
  if (found.kind === 'empty' || found.kind === 'other') return { channel: first, erase: true, status: 'first-install' };
  const follows = channelOf(found.version);
  if (!follows) {
    const beta = found.layout === 'recovery' && channels.find((c) => c.channel === 'beta');
    return { channel: beta ? 'beta' : first, erase: false, status: 'dev' };
  }
  // A beta panel follows beta while beta is served; once stable has caught up the
  // page serves no beta and the panel moves to stable.
  const target = channels.find((c) => c.channel === follows) ?? channels[0];
  if (!target) return { channel: first, erase: false, status: 'current' };
  if (found.kind === 'unfinished') return { channel: target.channel, erase: false, status: 'finish-install' };
  const order = compare(found.version, target.version);
  const status = order < 0 ? 'update' : order === 0 ? 'current' : 'ahead';
  return { channel: target.channel, erase: false, status };
}
