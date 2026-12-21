import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePartitionTable,
  parseAppDesc,
  bootPartition,
  classify,
  recommend,
  APP_DESC_OFFSET,
  APP_DESC_SIZE,
} from '../src/lib/ktouch-detect.mjs';
import { compareTags } from '../src/lib/release-tags.mjs';

// The K-Touch partition tables as released: 1.1 with two OTA slots, 1.2 with the
// recovery app in `factory` and one slot.
const LAYOUT_11 = [
  ['nvs', 1, 2, 0x9000, 0x6000],
  ['otadata', 1, 0, 0xf000, 0x2000],
  ['phy_init', 1, 1, 0x11000, 0x1000],
  ['ota_0', 0, 0x10, 0x20000, 0x680000],
  ['ota_1', 0, 0x11, 0x6a0000, 0x680000],
  ['storage', 1, 0x82, 0xd20000, 0x2c0000],
  ['cfg', 1, 0x82, 0xfe0000, 0x20000],
];
const LAYOUT_12 = [
  ['nvs', 1, 2, 0x9000, 0x6000],
  ['otadata', 1, 0, 0xf000, 0x2000],
  ['phy_init', 1, 1, 0x11000, 0x1000],
  ['factory', 0, 0, 0x20000, 0x180000],
  ['ota_0', 0, 0x10, 0x1a0000, 0xb80000],
  ['storage', 1, 0x82, 0xd20000, 0x2c0000],
  ['cfg', 1, 0x82, 0xfe0000, 0x20000],
];

// BigTreeTech's stock v1.1.0 table: otadata at 0xe000 and two OTA slots.
const LAYOUT_BTT = [
  ['nvs', 1, 2, 0x9000, 0x5000],
  ['otadata', 1, 0, 0xe000, 0x2000],
  ['app0', 0, 0x10, 0x10000, 0x480000],
  ['app1', 0, 0x11, 0x490000, 0x480000],
  ['spiffs', 1, 0x82, 0x910000, 0x6e0000],
  ['coredump', 1, 3, 0xff0000, 0x10000],
];

function tableBytes(rows) {
  const b = new Uint8Array(0xc00).fill(0xff);
  const v = new DataView(b.buffer);
  rows.forEach(([name, type, subtype, offset, size], i) => {
    const at = i * 32;
    b.set([0xaa, 0x50, type, subtype], at);
    v.setUint32(at + 4, offset, true);
    v.setUint32(at + 8, size, true);
    b.fill(0, at + 12, at + 28);
    b.set(new TextEncoder().encode(name), at + 12);
    v.setUint32(at + 28, 0, true);
  });
  return b;
}

function appBytes(project, version) {
  const b = new Uint8Array(APP_DESC_OFFSET + APP_DESC_SIZE).fill(0);
  const v = new DataView(b.buffer);
  b[0] = 0xe9;
  v.setUint32(APP_DESC_OFFSET, 0xabcd5432, true);
  b.set(new TextEncoder().encode(version), APP_DESC_OFFSET + 0x10);
  b.set(new TextEncoder().encode(project), APP_DESC_OFFSET + 0x30);
  b.set(new TextEncoder().encode('12:00:00'), APP_DESC_OFFSET + 0x50);
  b.set(new TextEncoder().encode('Dec 19 2026'), APP_DESC_OFFSET + 0x60);
  return b;
}

const erased = (n) => new Uint8Array(n).fill(0xff);

// The CRC values are the ones ESP-IDF writes: seq 1 is the 9a 98 43 47 seen in
// every otadata dump of a first OTA.
const SEQ_CRC = { 1: 0x4743989a, 2: 0x55f63774, 3: 0xed4a5011 };
function otadataBytes(entries) {
  const b = erased(0x2000);
  const v = new DataView(b.buffer);
  for (const [sector, seq, { state = 2, crc = SEQ_CRC[seq] } = {}] of entries) {
    const at = sector * 0x1000;
    v.setUint32(at, seq, true);
    v.setUint32(at + 24, state, true);
    v.setUint32(at + 28, crc, true);
  }
  return b;
}

const HELIX = 'helixscreen_esp32';
const RECOVERY = 'helixscreen_recovery';

test('reads every entry of a partition table and nothing past its end', () => {
  const t = parsePartitionTable(tableBytes(LAYOUT_12));
  assert.equal(t.length, 7);
  assert.deepEqual(t[3], { name: 'factory', type: 0, subtype: 0, offset: 0x20000, size: 0x180000 });
  assert.equal(t[4].offset, 0x1a0000);
});

test('an erased table reads as none', () => {
  assert.equal(parsePartitionTable(erased(0xc00)), null);
});

test('reads the project and version an image carries, and refuses an image without them', () => {
  assert.deepEqual(parseAppDesc(appBytes(HELIX, 'v1.1.4')), {
    version: 'v1.1.4',
    project: HELIX,
    time: '12:00:00',
    date: 'Dec 19 2026',
  });
  assert.equal(parseAppDesc(erased(0x120)), null);
  const noMagic = appBytes(HELIX, 'v1.1.4');
  noMagic[APP_DESC_OFFSET] = 0;
  assert.equal(parseAppDesc(noMagic), null);
});

test('the bootloader starts the slot the newest valid otadata entry names', () => {
  const t = parsePartitionTable(tableBytes(LAYOUT_11));
  assert.equal(bootPartition(t, erased(0x2000)).name, 'ota_0');
  assert.equal(bootPartition(t, otadataBytes([[0, 1]])).name, 'ota_0');
  assert.equal(bootPartition(t, otadataBytes([[0, 1], [1, 2]])).name, 'ota_1');
  assert.equal(bootPartition(t, otadataBytes([[0, 3], [1, 2]])).name, 'ota_0');
});

test('an otadata entry with a bad CRC or an invalid state is skipped', () => {
  const t = parsePartitionTable(tableBytes(LAYOUT_11));
  assert.equal(bootPartition(t, otadataBytes([[0, 1], [1, 2, { crc: 0x12345678 }]])).name, 'ota_0');
  assert.equal(bootPartition(t, otadataBytes([[0, 1], [1, 2, { state: 3 }]])).name, 'ota_0');
  assert.equal(bootPartition(t, otadataBytes([[0, 1], [1, 2, { state: 4 }]])).name, 'ota_0');
});

test('with blank otadata the factory app starts when there is one', () => {
  const t = parsePartitionTable(tableBytes(LAYOUT_12));
  assert.equal(bootPartition(t, erased(0x2000)).name, 'factory');
});

const read = (rows, apps, otadata = erased(0x2000)) => ({
  table: parsePartitionTable(tableBytes(rows)),
  otadata,
  apps,
});

test('an erased chip is empty', () => {
  assert.deepEqual(classify({ table: null, otadata: erased(0x2000), apps: {} }), { kind: 'empty' });
});

test('firmware that is not HelixScreen is reported by its project name', () => {
  const stock = read(
    [['nvs', 1, 2, 0x9000, 0x6000], ['factory', 0, 0, 0x10000, 0x300000]],
    { factory: appBytes('ktouch_ui', '2.3.1') },
  );
  assert.deepEqual(classify(stock), { kind: 'other', project: 'ktouch_ui' });
});

test("BigTreeTech's stock firmware is other firmware, named by its project", () => {
  const stock = read(LAYOUT_BTT, { app0: appBytes('K-Touch_V1_1_0_Beta1.bin', '50747de-dirty'), app1: erased(0x120) });
  assert.deepEqual(classify(stock), { kind: 'other', project: 'K-Touch_V1_1_0_Beta1.bin' });
});

test('a 1.1 panel reports the slot it boots, not the older one beside it', () => {
  const apps = { ota_0: appBytes(HELIX, 'v1.1.3'), ota_1: appBytes(HELIX, 'v1.1.4') };
  assert.deepEqual(classify(read(LAYOUT_11, apps, otadataBytes([[0, 1], [1, 2]]))), {
    kind: 'helixscreen',
    version: 'v1.1.4',
    layout: 'ota',
  });
  assert.equal(classify(read(LAYOUT_11, apps, otadataBytes([[0, 3], [1, 2]]))).version, 'v1.1.3');
});

test('a 1.2 panel reports the app in ota_0, though otadata is blank and the bootloader starts recovery', () => {
  const apps = { factory: appBytes(RECOVERY, '1.2.0-beta.1'), ota_0: appBytes(HELIX, 'v1.2.0-beta.1') };
  assert.deepEqual(classify(read(LAYOUT_12, apps)), { kind: 'helixscreen', version: 'v1.2.0-beta.1', layout: 'recovery' });
});

test('recovery with no app beside it is an unfinished install, with the version recovery carries', () => {
  const apps = { factory: appBytes(RECOVERY, '1.2.0-beta.1'), ota_0: erased(APP_DESC_OFFSET + APP_DESC_SIZE) };
  assert.deepEqual(classify(read(LAYOUT_12, apps)), { kind: 'unfinished', version: 'v1.2.0-beta.1' });
});

const BOTH = [
  { channel: 'stable', version: 'v1.1.4' },
  { channel: 'beta', version: 'v1.2.0-beta.2' },
];
const STABLE_ONLY = [{ channel: 'stable', version: 'v1.2.0' }];
const rec = (found, channels = BOTH) => recommend(found, channels, compareTags);
const helix = (version) => ({ kind: 'helixscreen', version, layout: 'ota' });

test('an empty or stock panel gets a first install of stable, erased', () => {
  assert.deepEqual(rec({ kind: 'empty' }), { channel: 'stable', erase: true, status: 'first-install' });
  assert.deepEqual(rec({ kind: 'other', project: 'x' }), { channel: 'stable', erase: true, status: 'first-install' });
});

test('a stable panel follows stable and keeps its settings', () => {
  assert.deepEqual(rec(helix('v1.1.3')), { channel: 'stable', erase: false, status: 'update' });
  assert.deepEqual(rec(helix('v1.1.4')), { channel: 'stable', erase: false, status: 'current' });
});

test('a beta panel follows beta while beta is served, and stable once it is not', () => {
  assert.deepEqual(rec(helix('v1.2.0-beta.1')), { channel: 'beta', erase: false, status: 'update' });
  assert.deepEqual(rec(helix('v1.2.0-beta.2')), { channel: 'beta', erase: false, status: 'current' });
  assert.deepEqual(rec(helix('v1.2.0-beta.2'), STABLE_ONLY), { channel: 'stable', erase: false, status: 'update' });
});

test('a panel on a release newer than anything served is ahead', () => {
  assert.equal(rec(helix('v1.1.5')).status, 'ahead');
});

test('a dev build is offered beta when it has the recovery layout, else stable, keeping settings', () => {
  const dev = (layout) => ({ kind: 'helixscreen', version: '63ba794', layout });
  assert.deepEqual(rec(dev('recovery')), { channel: 'beta', erase: false, status: 'dev' });
  assert.deepEqual(rec(dev('ota')), { channel: 'stable', erase: false, status: 'dev' });
  assert.deepEqual(rec(dev('recovery'), STABLE_ONLY), { channel: 'stable', erase: false, status: 'dev' });
});

test('a dev build keeps its hash as its version; a recovery release version gains its v', () => {
  const apps = { factory: appBytes(RECOVERY, '1.2.0-alpha.12'), ota_0: appBytes(HELIX, '63ba794') };
  assert.equal(classify(read(LAYOUT_12, apps)).version, '63ba794');
  const unfinished = { factory: appBytes(RECOVERY, '1.2.0-alpha.12'), ota_0: erased(APP_DESC_OFFSET + APP_DESC_SIZE) };
  assert.equal(classify(read(LAYOUT_12, unfinished)).version, 'v1.2.0-alpha.12');
});

test('an unfinished install is finished on the channel it was going to, keeping settings', () => {
  assert.deepEqual(rec({ kind: 'unfinished', version: 'v1.2.0-beta.1' }), {
    channel: 'beta',
    erase: false,
    status: 'finish-install',
  });
});

test('the page names what the panel runs and what it selected', async () => {
  const { describePanel } = await import('../src/lib/flash-messages.mjs');
  const say = (found) => describePanel(found, rec(found), BOTH);
  assert.match(say({ kind: 'empty' }), /empty.*Stable v1\.1\.4.*erase on/);
  assert.match(say({ kind: 'other', project: 'ktouch_ui' }), /ktouch_ui.*back the stock firmware up.*Stable v1\.1\.4/);
  // The project name BigTreeTech's v1.1.0 release carries.
  assert.match(say({ kind: 'other', project: 'K-Touch_V1_1_0_Beta1.bin' }), /runs BigTreeTech's stock firmware\. Installing/);
  assert.match(say(helix('v1.1.3')), /runs HelixScreen v1\.1\.3 \(stable\).*Stable v1\.1\.4 is available/);
  assert.match(say(helix('v1.2.0-beta.1')), /\(beta\).*Beta v1\.2\.0-beta\.2 is available/);
  assert.match(say(helix('v1.1.4')), /newest stable build/);
  assert.match(say(helix('v1.1.5')), /newer than any build offered/);
  assert.match(say({ kind: 'helixscreen', version: '63ba794', layout: 'recovery' }), /development build \(63ba794\).*Beta v1\.2\.0-beta\.2 is selected/);
  assert.match(say({ kind: 'unfinished', version: 'v1.2.0-beta.1' }), /did not finish.*Beta v1\.2\.0-beta\.2/);
});
