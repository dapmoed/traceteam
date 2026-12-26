/**
 * The snapshot of the work set and its check (T35, C6).
 *
 * The phone and the computer read the same format: the envelope repeats the
 * identifiers, the revision and the checksum of the payload. The check is
 * made in the same order on both sides: the version, the server, the data set,
 * the generation and the revision.
 */
import type { Result } from '../application/contracts';
import { err, ok, parseWorkspace } from '../application/contracts';

export const SNAPSHOT_SCHEMA_VERSION = 1;

/** The snapshot of the work set for reading. */
export interface SnapshotV1 {
  schemaVersion: number;
  serverId: string;
  datasetId: string;
  generationId: string;
  rev: number;
  createdAt: string;
  asOfDay: string;
  payload: unknown;
}

/** The manifest of the transmitted bytes. */
export interface ManifestV1 {
  schemaVersion: number;
  serverId: string;
  datasetId: string;
  generationId: string;
  rev: number;
  createdAt: string;
  size: number;
  sha256: string;
}

/** The source that is trusted by the receiver. */
export interface TrustedSource {
  serverId: string;
  datasetId: string;
  generationId: string;
  rev: number;
}

/** The snapshot that passed the check. */
export interface ValidatedSnapshot {
  snapshot: SnapshotV1;
  manifest: ManifestV1 | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Checks the working fields of the payload: the types, the dates and the
 * agreement with the header of the snapshot (F05). A snapshot that does not
 * pass the check never replaces the readable copy.
 */
export function validatePayloadStructure(
  payload: unknown,
  snapshot: Pick<SnapshotV1, 'datasetId' | 'generationId' | 'rev' | 'asOfDay'>,
): Result<true> {
  if (isRecord(payload) && payload.asOfDay !== undefined && payload.asOfDay !== snapshot.asOfDay) {
    return err({ code: 'SNAPSHOT_INVALID', message: 'Не совпадает рабочий день снимка', retryable: false });
  }
  const parsed = parseWorkspace(isRecord(payload) ? { asOfDay: snapshot.asOfDay, ...payload } : payload);
  if (!parsed.ok) return err({ ...parsed.error, code: 'SNAPSHOT_INVALID' });
  const ws = parsed.value;
  if (ws.asOfDay !== snapshot.asOfDay || ws.datasetId !== snapshot.datasetId ||
      ws.generationId !== snapshot.generationId || ws.rev !== snapshot.rev ||
      ws.cycles.some(cycle => cycle.periods.some(period => period.start > period.end))) {
    return err({ code: 'SNAPSHOT_INVALID', message: 'Снимок не согласован с заголовком или периодами работы', retryable: false });
  }
  return ok(true);
}

/**
 * Checks the snapshot against the trusted source. An old revision, an unknown
 * version, another server, another data set and a changed generation are
 * refused.
 */
export function validateSnapshot(
  input: unknown,
  trusted: TrustedSource,
  manifest: ManifestV1 | null = null,
): Result<ValidatedSnapshot> {
  if (!isRecord(input)) {
    return err({ code: 'SNAPSHOT_INVALID', message: 'Снимок имеет неверный формат', retryable: false });
  }
  const version = input.schemaVersion;
  if (version !== SNAPSHOT_SCHEMA_VERSION) {
    return err({
      code: 'SNAPSHOT_UNSUPPORTED_VERSION',
      message: `Неизвестная версия снимка: ${String(version)}`,
      retryable: false,
    });
  }
  const serverId = typeof input.serverId === 'string' ? input.serverId : '';
  if (serverId !== trusted.serverId) {
    return err({
      code: 'SNAPSHOT_UNTRUSTED_SERVER',
      message: 'Снимок получен от другого сервера',
      retryable: false,
    });
  }
  const datasetId = typeof input.datasetId === 'string' ? input.datasetId : '';
  if (datasetId !== trusted.datasetId) {
    return err({
      code: 'SNAPSHOT_DATASET_MISMATCH',
      message: 'Снимок принадлежит другому набору данных',
      retryable: false,
    });
  }
  const generationId = typeof input.generationId === 'string' ? input.generationId : '';
  if (generationId !== trusted.generationId) {
    return err({
      code: 'SNAPSHOT_GENERATION_CHANGED',
      message: 'Поколение набора данных изменилось, нужно подтверждение',
      retryable: false,
    });
  }
  const rev = typeof input.rev === 'number' ? input.rev : Number.NaN;
  if (!Number.isFinite(rev)) {
    return err({ code: 'SNAPSHOT_INVALID', message: 'В снимке нет ревизии', retryable: false });
  }
  if (rev < trusted.rev) {
    return err({
      code: 'SNAPSHOT_STALE_REVISION',
      message: `Снимок старее известной ревизии: ${rev} < ${trusted.rev}`,
      retryable: false,
    });
  }
  if (manifest) {
    if (manifest.rev !== rev || manifest.datasetId !== datasetId || manifest.generationId !== generationId) {
      return err({
        code: 'SNAPSHOT_MANIFEST_MISMATCH',
        message: 'Манифест не совпадает со снимком',
        retryable: false,
      });
    }
  }
  const snapshot: SnapshotV1 = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    serverId,
    datasetId,
    generationId,
    rev,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : '',
    asOfDay: typeof input.asOfDay === 'string' ? input.asOfDay : '',
    payload: isRecord(input.payload) ? { asOfDay: input.asOfDay, ...input.payload } : input.payload,
  };
  // The working fields are checked before the copy is switched (F05).
  const structure = validatePayloadStructure(snapshot.payload, snapshot);
  if (!structure.ok) return structure;
  return ok({ snapshot, manifest });
}

/** The checksum of the bytes in the hexadecimal form. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Checks the transmitted bytes against the manifest: the size and the
 * checksum must match, otherwise the stream is broken and the previous copy
 * stays in place.
 */
export async function verifySnapshotBytes(
  bytes: Uint8Array,
  manifest: ManifestV1,
): Promise<Result<ManifestV1>> {
  if (bytes.length !== manifest.size) {
    return err({
      code: 'SNAPSHOT_SIZE_MISMATCH',
      message: 'Размер снимка не совпадает с манифестом: поток оборван',
      retryable: false,
    });
  }
  const checksum = await sha256Hex(bytes);
  if (checksum !== manifest.sha256) {
    return err({
      code: 'SNAPSHOT_CHECKSUM_MISMATCH',
      message: 'Контрольная сумма снимка не совпадает с манифестом',
      retryable: false,
    });
  }
  return ok(manifest);
}
