import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

// Bundle the real SaveManager.ts to a temporary ESM module under scratch/
const tmpOut = path.resolve('node_modules/.cache/save-manager-test.mjs');
fs.mkdirSync(path.dirname(tmpOut), { recursive: true });
execSync(
  `./node_modules/.bin/esbuild src/core/SaveManager.ts --bundle --format=esm --platform=browser --outfile=${tmpOut}`,
  { stdio: 'inherit' }
);

// In-memory localStorage mock with fault injection support
function createMockStorage() {
  const store = new Map();
  let failKeyPrefix = null;
  let failCount = 0;
  return {
    get length() {
      return store.size;
    },
    key(i) {
      return Array.from(store.keys())[i] ?? null;
    },
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      if (failKeyPrefix && k.startsWith(failKeyPrefix) && failCount > 0) {
        failCount--;
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      store.set(String(k), String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
    _injectFail(prefix, times = 1) {
      failKeyPrefix = prefix;
      failCount = times;
    },
    _raw() {
      return store;
    },
  };
}

const mockLocal = createMockStorage();
const mockSession = createMockStorage();
globalThis.localStorage = mockLocal;
globalThis.sessionStorage = mockSession;
globalThis.window = {
  location: {
    reload() {
      // no-op in unit test
    },
  },
};

const { SaveManager, PRE_V130_BACKUP_KEY, computeDataChecksum } = await import(
  pathToFileURL(tmpOut).href
);

// Test 1: v1.3.0 save format (no checksum / no version) loads losslessly across all 3 slots,
// and PRE_V130_BACKUP_KEY stays untouched.
const preBackupValue = JSON.stringify({ backedUpAt: 1700000000000, keys: { windcrest_aether_essence_v1: '42' } });
mockLocal.setItem(PRE_V130_BACKUP_KEY, preBackupValue);
mockLocal.setItem('windcrest_slots_migrated_v1', '1');
mockLocal.setItem('windcrest_active_slot_v1', '1');

const v130Slot1Data = {
  windcrest_collected_shards_v1: JSON.stringify([0, 1, 2, 3, 4]),
  windcrest_story_v1: JSON.stringify({ currentAct: 2 }),
  windcrest_aether_essence_v1: '77',
  windcrest_shrines_v1: JSON.stringify({
    shrines: {
      skyward_gale: { discovered: true, cleared: true, relicClaimed: true, essenceClaimed: true },
    },
  }),
};
const v130Slot2Data = {
  windcrest_collected_shards_v1: JSON.stringify([5, 6]),
  windcrest_aether_essence_v1: '15',
};
const v130Slot3Data = {
  windcrest_collected_shards_v1: JSON.stringify([7]),
  windcrest_aether_essence_v1: '5',
};

mockLocal.setItem(
  'windcrest_save_slot_1',
  JSON.stringify({ slotId: 1, exists: true, updatedAt: 1700000001000, playtimeSeconds: 125, data: v130Slot1Data })
);
mockLocal.setItem(
  'windcrest_save_slot_2',
  JSON.stringify({ slotId: 2, exists: true, updatedAt: 1700000002000, playtimeSeconds: 40, data: v130Slot2Data })
);
mockLocal.setItem(
  'windcrest_save_slot_3',
  JSON.stringify({ slotId: 3, exists: true, updatedAt: 1700000003000, playtimeSeconds: 12, data: v130Slot3Data })
);
for (const [k, v] of Object.entries(v130Slot1Data)) {
  mockLocal.setItem(k, v);
}

const errors = [];
const recoveries = [];
const mgr = new SaveManager();
mgr.setCallbacks({
  onStorageError: (m) => errors.push(m),
  onRecovery: (slotId, m) => recoveries.push({ slotId, m }),
});

const sums1 = mgr.getSlotSummaries();
assert.equal(sums1[0].shardsCollected, 5, 'Slot 1 v1.3.0 shards preserved');
assert.equal(sums1[0].relicsCount, 1, 'Slot 1 v1.3.0 relic preserved');
assert.equal(sums1[0].actLabel, 'Act II · Sunstone', 'Slot 1 v1.3.0 act preserved');
assert.equal(sums1[1].shardsCollected, 2, 'Slot 2 v1.3.0 shards preserved');
assert.equal(sums1[2].shardsCollected, 1, 'Slot 3 v1.3.0 shards preserved');
assert.equal(mockLocal.getItem(PRE_V130_BACKUP_KEY), preBackupValue, 'PRE_V130_BACKUP_KEY untouched');
console.log('PASS Test 1: v1.3.0 saves load losslessly across all 3 slots');

// Test 2: Atomic flush upgrades checksum and creates _bak; quota failure preserves old primary!
assert.equal(mgr.flushActiveSlot(), true);
const afterFirstFlush = JSON.parse(mockLocal.getItem('windcrest_save_slot_1'));
assert.equal(afterFirstFlush.checksum, computeDataChecksum(afterFirstFlush.data));
assert.ok(mockLocal.getItem('windcrest_save_slot_1_bak'), 'Backup created on write');
assert.equal(mockLocal.getItem('windcrest_save_slot_1_tmp'), null, 'Temp key cleaned up');

// Now mutate live data, inject quota failure on _tmp, verify old primary is untouched & error emitted
const savedBeforeFail = mockLocal.getItem('windcrest_save_slot_1');
mockLocal.setItem('windcrest_aether_essence_v1', '999');
mockLocal._injectFail('windcrest_save_slot_1_tmp', 1);
const failOk = mgr.flushActiveSlot();
assert.equal(failOk, false, 'Write returns false on quota failure');
assert.equal(mockLocal.getItem('windcrest_save_slot_1'), savedBeforeFail, 'Old primary preserved intact');
assert.ok(errors.length >= 1, 'Storage error callback emitted');
console.log('PASS Test 2: Atomic write, _bak rotation, and quota failure safety');

// Test 3: Corrupted primary recovers automatically from _bak
mockLocal.setItem('windcrest_save_slot_1', '{CORRUPT_JSON!!!');
recoveries.length = 0;
const mgrRecover = new SaveManager();
mgrRecover.setCallbacks({
  onStorageError: (m) => errors.push(m),
  onRecovery: (slotId, m) => recoveries.push({ slotId, m }),
});
assert.equal(recoveries.length, 1, 'Recovery notice emitted on corrupt primary');
const recoveredSlot1 = JSON.parse(mockLocal.getItem('windcrest_save_slot_1'));
assert.equal(recoveredSlot1.exists, true, 'Primary repaired from _bak');
assert.equal(JSON.parse(recoveredSlot1.data.windcrest_collected_shards_v1).length, 5);
console.log('PASS Test 3: Corrupted primary save auto-recovers from _bak');

// Test 4: Tampered checksum detected as corrupt and recovers from _bak
const goodBackupBeforeTamper = mockLocal.getItem('windcrest_save_slot_1_bak');
const tampered = JSON.parse(mockLocal.getItem('windcrest_save_slot_1'));
tampered.data.windcrest_aether_essence_v1 = '999999'; // checksum no longer matches!
mockLocal.setItem('windcrest_save_slot_1', JSON.stringify(tampered));
recoveries.length = 0;
const mgrTamper = new SaveManager();
mgrTamper.setCallbacks({
  onRecovery: (slotId, m) => recoveries.push({ slotId, m }),
});
assert.equal(recoveries.length, 1, 'Tampered checksum triggered _bak recovery');
assert.equal(mockLocal.getItem('windcrest_save_slot_1_bak'), goodBackupBeforeTamper);
console.log('PASS Test 4: Checksum mismatch detected and recovered from _bak');

// Test 5: Export -> invalid rejected -> valid parsed -> import round-trip restores all keys
mockLocal.setItem('windcrest_aether_essence_v1', '77');
assert.equal(mgrTamper.flushActiveSlot(), true);
const exportedCode = mgrTamper.exportActiveSlotCode();
assert.ok(exportedCode.startsWith('WC1:'), 'Export code starts with WC1:');

assert.equal(mgrTamper.parseSaveCode('').ok, false, 'Empty code rejected');
assert.equal(mgrTamper.parseSaveCode('BAD:abc').ok, false, 'Bad prefix rejected');
assert.equal(mgrTamper.parseSaveCode('WC1:not-valid-b64!@#').ok, false, 'Bad base64 rejected');
const tamperedCode = exportedCode.slice(0, -4) + 'AAAA';
assert.equal(mgrTamper.parseSaveCode(tamperedCode).ok, false, 'Tampered code rejected');

const parsedOk = mgrTamper.parseSaveCode(exportedCode);
assert.equal(parsedOk.ok, true, 'Valid code parses');
assert.equal(parsedOk.envelope.summary.shardsCollected, 5);
assert.equal(parsedOk.envelope.summary.relicsCount, 1);

// Wipe Slot 1 live keys & import into Slot 1
mockLocal.setItem('windcrest_collected_shards_v1', '[]');
mockLocal.setItem('windcrest_aether_essence_v1', '0');
const importRes = mgrTamper.importSaveCodeToSlot(exportedCode, 1);
assert.equal(importRes.ok, true, 'Import succeeds');
assert.equal(importRes.reloaded, true, 'Active slot import requests reload');
assert.equal(JSON.parse(mockLocal.getItem('windcrest_collected_shards_v1')).length, 5, 'Shards restored');
assert.equal(mockLocal.getItem('windcrest_aether_essence_v1'), '77', 'Essence restored');
assert.equal(mockLocal.getItem(PRE_V130_BACKUP_KEY), preBackupValue, 'PRE_V130_BACKUP_KEY still untouched');
console.log('PASS Test 5: Export -> validation -> import round-trip');

fs.unlinkSync(tmpOut);
console.log('ALL PHASE 1 SAVE TESTS PASSED');
