/**
 * T35 — the snapshot for reading and the version of the protocol.
 *
 * The contract fixture is read on both sides: the same file is checked in
 * Rust and in TypeScript, and the received set gives the same load and the
 * same deadlines as the source one.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  sha256Hex,
  validateSnapshot,
  verifySnapshotBytes,
  type ManifestV1,
  type SnapshotV1,
  type TrustedSource,
} from '../../src/platform/snapshot';
import { analyticsView } from '../../src/application/analytics';
import { reportFilter } from '../../src/domain/reportFilter';
import type { Workspace } from '../../src/domain/model';

const FIXTURE = resolve(__dirname, '../fixtures/contracts/snapshot-v1.json');

function readFixture(): SnapshotV1 {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as SnapshotV1;
}

function trustedOf(snapshot: SnapshotV1): TrustedSource {
  return {
    serverId: snapshot.serverId,
    datasetId: snapshot.datasetId,
    generationId: snapshot.generationId,
    rev: snapshot.rev,
  };
}

function manifestOf(snapshot: SnapshotV1, bytes: Uint8Array): ManifestV1 {
  return {
    schemaVersion: 1,
    serverId: snapshot.serverId,
    datasetId: snapshot.datasetId,
    generationId: snapshot.generationId,
    rev: snapshot.rev,
    createdAt: snapshot.createdAt,
    size: bytes.length,
    sha256: '',
  };
}

describe('T35 the check of the snapshot', () => {
  it('T35 the contract fixture passes the check', () => {
    const snapshot = readFixture();
    const result = validateSnapshot(snapshot, trustedOf(snapshot));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.snapshot.rev).toBe(snapshot.rev);
    expect(result.value.snapshot.schemaVersion).toBe(1);
  });

  it('T35 the fields of the format are explicit', () => {
    const snapshot = readFixture();
    const payload = snapshot.payload as Record<string, unknown>;
    for (const field of ['serverId', 'createdAt', 'payload']) {
      expect(payload[field]).toBeUndefined();
    }
    for (const field of ['tasks', 'employees', 'calendar', 'events', 'notes', 'atomics']) {
      expect(payload[field]).toBeDefined();
    }
  });

  it('T35 the old revision is refused', () => {
    const snapshot = readFixture();
    const trusted = { ...trustedOf(snapshot), rev: snapshot.rev + 1 };
    const result = validateSnapshot(snapshot, trusted);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SNAPSHOT_STALE_REVISION');
  });

  it('T35 the unknown version is refused', () => {
    const snapshot = { ...readFixture(), schemaVersion: 2 };
    const result = validateSnapshot(snapshot, trustedOf(readFixture()));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SNAPSHOT_UNSUPPORTED_VERSION');
  });

  it('T35 another server and another data set are refused', () => {
    const snapshot = readFixture();
    const other = validateSnapshot(snapshot, { ...trustedOf(snapshot), serverId: 'server-02' });
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.error.code).toBe('SNAPSHOT_UNTRUSTED_SERVER');

    const foreign = validateSnapshot(snapshot, { ...trustedOf(snapshot), datasetId: 'other' });
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.error.code).toBe('SNAPSHOT_DATASET_MISMATCH');
  });

  it('T35 the changed generation after a restore needs a confirmation', () => {
    const snapshot = readFixture();
    const result = validateSnapshot(snapshot, { ...trustedOf(snapshot), generationId: 'generation-2' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SNAPSHOT_GENERATION_CHANGED');
  });

  it('T35 the broken stream is refused and the previous copy stays', async () => {
    const snapshot = readFixture();
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    const manifest = { ...manifestOf(snapshot, bytes), sha256: await sha256Hex(bytes) };

    // The whole stream matches the manifest.
    const whole = await verifySnapshotBytes(bytes, manifest);
    expect(whole.ok).toBe(true);

    // The broken stream does not match the size of the manifest.
    const broken = bytes.slice(0, bytes.length - 100);
    const result = await verifySnapshotBytes(broken, manifest);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SNAPSHOT_SIZE_MISMATCH');
  });

  it('T35 the changed bytes are refused by the checksum', async () => {
    const snapshot = readFixture();
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    const manifest = { ...manifestOf(snapshot, bytes), sha256: await sha256Hex(bytes) };
    const changed = new Uint8Array(bytes);
    changed[changed.length - 2] = changed[changed.length - 2] === 0x7d ? 0x7c : 0x7d;
    const result = await verifySnapshotBytes(changed, manifest);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SNAPSHOT_CHECKSUM_MISMATCH');
  });
});

describe('T35 the received set gives the same numbers', () => {
  it('T35 the same filters give the same load and the same deadlines', () => {
    const snapshot = readFixture();
    const source = JSON.parse(
      readFileSync(resolve(__dirname, '../fixtures/contracts/workspace.json'), 'utf8'),
    ) as Workspace;
    const received = snapshot.payload as Workspace;

    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13' });
    const origin = analyticsView(source, filter);
    const copy = analyticsView(received, filter);

    expect(copy.load).toEqual(origin.load);
    expect(copy.deadlines).toEqual(origin.deadlines);
    // The whole report of the period is the same.
    expect(JSON.stringify(copy.report)).toBe(JSON.stringify(origin.report));
  });
});
