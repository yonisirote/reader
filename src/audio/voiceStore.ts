const DB_NAME = 'soundslide_voices_v1';
const DB_VERSION = 1;
const STORE_NAME = 'phonemes';

const memoryFallback = new Map<string, Blob>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openVoiceDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open voice database'));
  });
}

async function runTransaction<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openVoiceDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const store = tx.objectStore(STORE_NAME);
      const request = operation(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Voice store request failed'));
      tx.onerror = () => reject(tx.error ?? new Error('Voice store transaction failed'));
    });
  } finally {
    db.close();
  }
}

export async function saveCustomVoice(phonemeId: string, blob: Blob): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallback.set(phonemeId, blob);
    return;
  }
  try {
    await runTransaction('readwrite', (store) => store.put(blob, phonemeId));
  } catch {
    memoryFallback.set(phonemeId, blob);
  }
}

export async function getCustomVoice(phonemeId: string): Promise<Blob | null> {
  if (!hasIndexedDb()) {
    return memoryFallback.get(phonemeId) ?? null;
  }
  try {
    const result = await runTransaction<Blob | undefined>('readonly', (store) =>
      store.get(phonemeId),
    );
    if (result) return result;
  } catch {
    // Fall through to in-memory fallback.
  }
  return memoryFallback.get(phonemeId) ?? null;
}

export async function deleteCustomVoice(phonemeId: string): Promise<void> {
  memoryFallback.delete(phonemeId);
  if (!hasIndexedDb()) return;
  try {
    await runTransaction('readwrite', (store) => store.delete(phonemeId));
  } catch {
    // Ignore storage failures; memory copy already removed.
  }
}

export async function listCustomVoiceIds(): Promise<string[]> {
  if (!hasIndexedDb()) {
    return [...memoryFallback.keys()];
  }
  try {
    const keys = await runTransaction<IDBValidKey[]>('readonly', (store) =>
      store.getAllKeys(),
    );
    const dbIds = keys.filter((k): k is string => typeof k === 'string');
    const merged = new Set<string>(dbIds);
    for (const id of memoryFallback.keys()) merged.add(id);
    return [...merged];
  } catch {
    return [...memoryFallback.keys()];
  }
}

export async function clearAllCustomVoices(): Promise<void> {
  memoryFallback.clear();
  if (!hasIndexedDb()) return;
  try {
    await runTransaction('readwrite', (store) => store.clear());
  } catch {
    // Nothing else to clear.
  }
}

/**
 * Trim leading/trailing silence from a recorded/decoded buffer, keeping a 15ms
 * margin and a 6ms fade-in/fade-out to avoid clicks. Silent or empty buffers
 * are returned unchanged so playback remains safe.
 */
export function trimAudioBufferSilence(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  threshold = 0.015,
): AudioBuffer {
  const sampleRate = buffer.sampleRate;
  const frameCount = buffer.length;
  const channelCount = buffer.numberOfChannels;
  if (frameCount === 0 || channelCount === 0) return buffer;

  let firstLoud = -1;
  let lastLoud = -1;

  for (let ch = 0; ch < channelCount; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < frameCount; i++) {
      if (Math.abs(data[i]) > threshold) {
        if (firstLoud === -1 || i < firstLoud) firstLoud = i;
        if (i > lastLoud) lastLoud = i;
      }
    }
  }

  // Fully silent buffer (or below threshold): leave as-is.
  if (firstLoud === -1 || lastLoud === -1) return buffer;

  const marginSamples = Math.floor(0.015 * sampleRate);
  const start = Math.max(0, firstLoud - marginSamples);
  const end = Math.min(frameCount, lastLoud + 1 + marginSamples);
  const trimmedLength = end - start;
  if (trimmedLength <= 0) return buffer;

  // Nothing to trim.
  if (start === 0 && end === frameCount) return buffer;

  const out = ctx.createBuffer(channelCount, trimmedLength, sampleRate);
  const fadeSamples = Math.min(
    Math.floor(0.006 * sampleRate),
    Math.floor(trimmedLength / 2),
  );

  for (let ch = 0; ch < channelCount; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    for (let i = 0; i < trimmedLength; i++) {
      let sample = src[start + i];
      if (fadeSamples > 0) {
        if (i < fadeSamples) {
          sample *= i / fadeSamples;
        } else if (i >= trimmedLength - fadeSamples) {
          sample *= (trimmedLength - 1 - i) / fadeSamples;
        }
      }
      dst[i] = sample;
    }
  }

  return out;
}
