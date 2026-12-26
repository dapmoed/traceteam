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
import { buildExport, exportFiles } from '../../src/application/export';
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

describe('T35 the private notes stay with the owner and out of the reports (№02)', () => {
  it('T35 the private note is in the notes of the snapshot and absent from the events and reports', () => {
    const snapshot = readFixture();
    const payload = snapshot.payload as Workspace;
    const privateNotes = payload.notes.filter((note) => note.scope === 'employee_private');
    expect(privateNotes.length).toBeGreaterThan(0);
    const body = privateNotes[0].body;
    expect(body.length).toBeGreaterThan(8);

    // The phone of the owner receives the note in the list of notes.
    expect(payload.notes.some((note) => note.id === privateNotes[0].id)).toBe(true);

    // The history and the serialized fields of the snapshot do not hold the text.
    expect(JSON.stringify(payload.events)).not.toContain(body);
    expect(JSON.stringify(payload.meetings)).not.toContain(body);
    expect(JSON.stringify(payload.atomics)).not.toContain(body);

    // The reports and the export do not hold the text.
    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13' });
    const view = analyticsView(payload, filter);
    expect(JSON.stringify(view)).not.toContain(body);
    const book = buildExport(payload, view, filter);
    expect(JSON.stringify(book)).not.toContain(body);
    for (const file of exportFiles(book, 'csv')) {
      expect(file.content ?? '').not.toContain(body);
    }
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

describe('F05 the working fields of the snapshot', () => {
  it('F05 the payload must agree with the header of the snapshot', () => {
    const snapshot = readFixture();
    const broken = {
      ...snapshot,
      payload: { ...(snapshot.payload as Record<string, unknown>), asOfDay: 'не дата' },
    };
    const result = validateSnapshot(broken, trustedOf(snapshot));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SNAPSHOT_INVALID');
    expect(result.error.message).toContain('рабочий день');
  });

  it('F05 the copies of the older versions stay readable', () => {
    const snapshot = readFixture();
    const payload = { ...(snapshot.payload as Record<string, unknown>) };
    delete payload.asOfDay;
    const result = validateSnapshot({ ...snapshot, payload }, trustedOf(snapshot));
    expect(result.ok).toBe(true);
  });
});

it('G05 refuses incompatible collections and header fields before publication', () => {
  const snapshot = readFixture();
  for (const patch of [{ cycles: {} }, { tasks: [null] }, { asOfDay: '2026-12-08' }, { rev: 2 },
    { cycles: [{ periods: {} }] }, { employees: null }]) {
    const payload = { ...(snapshot.payload as object), ...patch };
    expect(validateSnapshot({ ...snapshot, payload }, trustedOf(snapshot)).ok).toBe(false);
  }
});
