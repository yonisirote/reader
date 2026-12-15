import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PHONEMES, type PhonemeDef } from '../data/phonemes';
import { TILE_LIST, formatGrapheme } from '../data/tiles';
import { invalidatePhonemeCache, playPhoneme } from '../audio/audioEngine';
import {
  clearAllCustomVoices,
  deleteCustomVoice,
  listCustomVoiceIds,
  saveCustomVoice,
} from '../audio/voiceStore';

export interface SoundSlideSettings {
  autoBlendOnSlide: boolean;
  tapAddsToWord: boolean;
  showPictureHints: boolean;
  isUppercase: boolean;
}

interface ParentStudioProps {
  onClose: () => void;
  unlocked: boolean;
  onUnlock: () => void;
  settings: SoundSlideSettings;
  onSettingsChange: (partial: Partial<SoundSlideSettings>) => void;
}

interface GateQuestion {
  a: number;
  b: number;
  answer: number;
  options: number[];
}

function makeGateQuestion(): GateQuestion {
  const a = 3 + Math.floor(Math.random() * 7);
  const b = 2 + Math.floor(Math.random() * 8);
  const answer = a + b;
  const options = new Set<number>([answer]);
  let guard = 0;
  while (options.size < 3 && guard < 40) {
    guard += 1;
    const delta = [-3, -2, -1, 1, 2, 3, 4][Math.floor(Math.random() * 7)];
    const candidate = answer + delta;
    if (candidate > 0) options.add(candidate);
  }
  const shuffled = [...options];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return { a, b, answer, options: shuffled };
}

const VOWEL_IDS = [
  'a_short',
  'a_long',
  'e_short',
  'e_long',
  'silent_e',
  'i_short',
  'i_long',
  'o_short',
  'o_long',
  'u_short',
  'u_long_yu',
];

const CONSONANT_IDS = [
  'b',
  'k',
  'd',
  'f',
  'g',
  'h',
  'j',
  'l',
  'm',
  'n',
  'p',
  'kw',
  'r',
  's',
  't',
  'v',
  'w',
  'ks',
  'y_cons',
  'z',
];

const DIGRAPH_TEAM_IDS = [
  'sh',
  'ch',
  'th_unvoiced',
  'th_voiced',
  'ng',
  'a_broad',
  'oo_long',
  'oo_short',
  'ou_ow',
  'oi_oy',
  'ar',
  'or',
  'er',
];

const PHONEME_GROUPS: { title: string; ids: string[] }[] = [
  { title: 'Vowels', ids: VOWEL_IDS },
  { title: 'Consonants', ids: CONSONANT_IDS },
  { title: 'Digraphs & Teams', ids: DIGRAPH_TEAM_IDS },
];

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', ''];

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const candidate of MIME_CANDIDATES) {
    if (candidate === '') return '';
    try {
      if (MediaRecorder.isTypeSupported(candidate)) return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return '';
}

function describeMicError(err: unknown): string {
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone permission was blocked. Allow microphone access in your browser settings, then try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The microphone is busy or unavailable. Close other apps using it and try again.';
  }
  return 'Could not start recording. Please check microphone permissions and try again.';
}

function formatElapsed(ms: number): string {
  const totalTenths = Math.floor(ms / 100);
  const minutes = Math.floor(totalTenths / 600);
  const seconds = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function graphemeForPhoneme(phonemeId: string, isUppercase: boolean): string {
  const tile = TILE_LIST.find((t) => t.phonemeIds.includes(phonemeId));
  if (tile) return formatGrapheme(tile.grapheme, isUppercase);
  const def = PHONEMES[phonemeId];
  return def ? def.label.slice(0, 1) : '•';
}

function ToggleRow({
  label,
  description,
  checked,
  onToggle,
}: {
  label: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-2xl border-2 border-[#F1E7DA] bg-[#FFFDF8] px-4 py-3">
      <div className="min-w-0">
        <p className="text-base font-extrabold text-[#2B2A3B]">{label}</p>
        <p className="text-sm font-semibold text-[#8A7A6C]">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onToggle}
        className={`relative h-9 w-16 shrink-0 rounded-full border-2 transition-colors ${
          checked
            ? 'border-[#10B981] bg-[#10B981]'
            : 'border-[#D6CCBF] bg-[#EFE7DC]'
        }`}
      >
        <span
          className={`absolute top-0.5 h-7 w-7 rounded-full bg-white shadow-md transition-all ${
            checked ? 'left-[30px]' : 'left-0.5'
          }`}
        />
      </button>
    </div>
  );
}

export default function ParentStudio({
  onClose,
  unlocked,
  onUnlock,
  settings,
  onSettingsChange,
}: ParentStudioProps) {
  const [gate, setGate] = useState<GateQuestion>(() => makeGateQuestion());
  const [gateMessage, setGateMessage] = useState<string | null>(null);
  const [gateWrong, setGateWrong] = useState(false);
  const [activeTab, setActiveTab] = useState<'voices' | 'settings'>('voices');

  const [customIds, setCustomIds] = useState<Set<string>>(() => new Set());
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const recordStartRef = useRef(0);
  const startingRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopStreamTracks = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setNotice(null);
      noticeTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let alive = true;
    void listCustomVoiceIds()
      .then((ids) => {
        if (alive && mountedRef.current) setCustomIds(new Set(ids));
      })
      .catch(() => {});
    return () => {
      alive = false;
      mountedRef.current = false;
      clearTimer();
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
      const rec = recorderRef.current;
      if (rec) {
        try {
          rec.onstop = null;
          rec.ondataavailable = null;
          rec.onerror = null;
          if (rec.state !== 'inactive') rec.stop();
        } catch {
          // Ignore stop errors during unmount.
        }
        recorderRef.current = null;
      }
      stopStreamTracks();
      chunksRef.current = [];
    };
  }, [clearTimer, stopStreamTracks]);

  const startRecording = async (phonemeId: string) => {
    if (recordingId || startingRef.current) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMicError('Recording is not supported in this browser.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setMicError('Recording is not supported in this browser.');
      return;
    }

    setMicError(null);
    startingRef.current = true;
    setIsStarting(true);

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      startingRef.current = false;
      if (mountedRef.current) {
        setIsStarting(false);
        setMicError(describeMicError(err));
      }
      return;
    }

    if (!mountedRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      startingRef.current = false;
      return;
    }

    try {
      const mimeType = pickMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      streamRef.current = stream;
      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };

      recorder.onerror = () => {
        if (!mountedRef.current) return;
        clearTimer();
        stopStreamTracks();
        recorderRef.current = null;
        try {
          recorder.onstop = null;
          if (recorder.state !== 'inactive') recorder.stop();
        } catch {
          // Ignore stop errors.
        }
        startingRef.current = false;
        setIsStarting(false);
        setRecordingId(null);
        setElapsedMs(0);
        setMicError('Recording failed. Please try again.');
      };

      recorder.onstop = () => {
        clearTimer();
        stopStreamTracks();
        if (recorderRef.current === recorder) recorderRef.current = null;
        const chunks = chunksRef.current;
        chunksRef.current = [];
        if (!mountedRef.current) return;
        const finalType = mimeType || recorder.mimeType || 'audio/webm';
        const blob = chunks.length > 0 ? new Blob(chunks, { type: finalType }) : null;
        startingRef.current = false;
        setIsStarting(false);
        setRecordingId(null);
        setElapsedMs(0);
        if (!blob || blob.size === 0) {
          setMicError('No audio was captured. Please try again and speak close to the microphone.');
          return;
        }
        void saveCustomVoice(phonemeId, blob)
          .then(() => listCustomVoiceIds())
          .then((ids) => {
            invalidatePhonemeCache(phonemeId);
            if (!mountedRef.current) return;
            setCustomIds(new Set(ids));
            setMicError(null);
            showNotice(`Saved your voice for ${PHONEMES[phonemeId]?.label ?? phonemeId}.`);
          })
          .catch(() => {
            if (mountedRef.current) {
              setMicError('Could not save the recording. Please try again.');
            }
          });
      };

      recorder.start();
      recordStartRef.current = performance.now();
      setElapsedMs(0);
      setRecordingId(phonemeId);
      setIsStarting(false);
      clearTimer();
      timerRef.current = window.setInterval(() => {
        if (mountedRef.current) {
          setElapsedMs(performance.now() - recordStartRef.current);
        }
      }, 100);
    } catch (err) {
      stopStreamTracks();
      recorderRef.current = null;
      startingRef.current = false;
      if (mountedRef.current) {
        setIsStarting(false);
        setMicError(describeMicError(err));
      }
    }
  };

  const stopRecording = () => {
    clearTimer();
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        stopStreamTracks();
        recorderRef.current = null;
        startingRef.current = false;
        setIsStarting(false);
        setRecordingId(null);
        setElapsedMs(0);
      }
    }
  };

  const handleAnswer = (value: number) => {
    if (value === gate.answer) {
      setGateMessage(null);
      setGateWrong(false);
      onUnlock();
      return;
    }
    setGateWrong(true);
    setGateMessage('Not quite — try again!');
    setGate(makeGateQuestion());
    window.setTimeout(() => {
      if (mountedRef.current) setGateWrong(false);
    }, 350);
  };

  const handleTabChange = (next: 'voices' | 'settings') => {
    if (next === activeTab) return;
    if (recordingId && recorderRef.current && recorderRef.current.state !== 'inactive') {
      stopRecording();
    }
    setMicError(null);
    setActiveTab(next);
  };

  const handlePlay = (phoneme: PhonemeDef) => {
    void playPhoneme(phoneme.id);
  };

  const handleResetOne = async (phonemeId: string) => {
    if (recordingId) return;
    await deleteCustomVoice(phonemeId);
    invalidatePhonemeCache(phonemeId);
    const ids = await listCustomVoiceIds();
    if (!mountedRef.current) return;
    setCustomIds(new Set(ids));
    showNotice(`Reset ${PHONEMES[phonemeId]?.label ?? phonemeId} to the bundled voice.`);
  };

  const handleResetAll = async () => {
    if (recordingId || customIds.size === 0) return;
    await clearAllCustomVoices();
    invalidatePhonemeCache();
    const ids = await listCustomVoiceIds();
    if (!mountedRef.current) return;
    setCustomIds(new Set(ids));
    showNotice('All custom voices reset to bundled voices.');
  };

  const groups = useMemo(
    () =>
      PHONEME_GROUPS.map((group) => ({
        title: group.title,
        phonemes: group.ids
          .map((id) => PHONEMES[id])
          .filter((p): p is PhonemeDef => Boolean(p)),
      })),
    [],
  );

  const anyRecording = recordingId !== null || isStarting;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[#2B2A3B]/45 p-2 backdrop-blur-sm sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Parent Studio"
        className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-[30px] border-4 border-white bg-[#FFFBF2] shadow-[0_24px_70px_rgba(43,42,59,0.35)]"
      >
        <div className="flex items-center justify-between gap-3 border-b-2 border-[#F1E7DA] bg-white/80 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#FFF0F0] text-xl"
            >
              🔒
            </span>
            <div>
              <h2 className="text-lg font-extrabold leading-tight text-[#2B2A3B] sm:text-xl">
                Parent Studio
              </h2>
              <p className="text-xs font-semibold text-[#8A7A6C] sm:text-sm">
                {unlocked ? 'Record your voice & tune the app' : 'Grown-ups only — solve to enter'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Parent Studio"
            className="btn-3d flex h-10 w-10 items-center justify-center rounded-2xl border-2 border-[#E2E8F0] bg-white text-lg font-black text-[#64748B]"
            style={{ ['--btn-depth' as string]: '#CBD5E1' }}
          >
            ✕
          </button>
        </div>

        {!unlocked ? (
          <div className="flex flex-col items-center gap-5 px-5 py-7 text-center sm:py-9">
            <p className="text-sm font-bold text-[#8A7A6C]">
              What is{' '}
              <span className="text-2xl font-black text-[#2B2A3B]">
                {gate.a} + {gate.b}
              </span>
              ?
            </p>
            <div
              key={`${gate.a}-${gate.b}`}
              className={`grid w-full max-w-sm grid-cols-3 gap-3 ${gateWrong ? 'animate-wiggle' : ''}`}
            >
              {gate.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => handleAnswer(option)}
                  className="btn-3d rounded-2xl border-2 border-[#BFDBFE] bg-[#EFF6FF] py-4 text-2xl font-black text-[#2563EB]"
                  style={{ ['--btn-depth' as string]: '#93C5FD' }}
                >
                  {option}
                </button>
              ))}
            </div>
            {gateMessage && (
              <p role="status" className="text-sm font-bold text-[#E5484D]">
                {gateMessage}
              </p>
            )}
            <p className="max-w-xs text-xs font-semibold text-[#A89A8C]">
              This quick check keeps little learners out of the grown-up settings.
            </p>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 border-b-2 border-[#F1E7DA] bg-[#FFF7EC] px-3 py-2 sm:px-5">
              <button
                type="button"
                onClick={() => handleTabChange('voices')}
                className={`rounded-full px-4 py-2 text-sm font-extrabold transition ${
                  activeTab === 'voices'
                    ? 'bg-[#FF6B6B] text-white shadow-[0_3px_0_#D94F4F]'
                    : 'text-[#9A6B4C] hover:bg-white/70'
                }`}
              >
                🎙️ Voice Recorder
              </button>
              <button
                type="button"
                onClick={() => handleTabChange('settings')}
                className={`rounded-full px-4 py-2 text-sm font-extrabold transition ${
                  activeTab === 'settings'
                    ? 'bg-[#3B82F6] text-white shadow-[0_3px_0_#2563EB]'
                    : 'text-[#9A6B4C] hover:bg-white/70'
                }`}
              >
                ⚙️ Settings
              </button>
            </div>

            <div className="soft-scroll flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-4">
              {activeTab === 'voices' ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-[#FDE68A] bg-[#FFFBEB] px-3 py-2.5">
                    <p className="text-xs font-bold text-[#92400E] sm:text-sm">
                      Record your own voice for any sound. Custom clips are saved on this device
                      and used automatically.
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleResetAll()}
                      disabled={customIds.size === 0 || anyRecording}
                      className="btn-3d rounded-xl border-2 border-[#FCA5A5] bg-white px-3 py-1.5 text-xs font-extrabold text-[#B91C1C] disabled:cursor-default disabled:opacity-45"
                      style={{ ['--btn-depth' as string]: '#F87171' }}
                    >
                      ↺ Reset All Custom Voices
                    </button>
                  </div>

                  {(micError || notice) && (
                    <div
                      role="status"
                      className={`rounded-2xl border-2 px-3 py-2 text-sm font-bold ${
                        micError
                          ? 'border-[#FCA5A5] bg-[#FEF2F2] text-[#B91C1C]'
                          : 'border-[#86EFAC] bg-[#F0FDF4] text-[#166534]'
                      }`}
                    >
                      {micError ?? notice}
                    </div>
                  )}

                  {groups.map((group) => (
                    <section key={group.title} className="space-y-2">
                      <h3 className="px-1 text-xs font-black uppercase tracking-[0.14em] text-[#B08968]">
                        {group.title}
                      </h3>
                      <div className="space-y-1.5">
                        {group.phonemes.map((phoneme) => {
                          const isRecordingThis = recordingId === phoneme.id;
                          const hasCustom = customIds.has(phoneme.id);
                          const grapheme = graphemeForPhoneme(phoneme.id, settings.isUppercase);
                          return (
                            <div
                              key={phoneme.id}
                              className={`flex flex-wrap items-center gap-2 rounded-2xl border-2 px-2.5 py-2 sm:flex-nowrap ${
                                isRecordingThis
                                  ? 'border-[#FF6B6B] bg-[#FFF0F0]'
                                  : 'border-[#F1E7DA] bg-white/80'
                              }`}
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2">
                                <span className="flex h-9 w-11 shrink-0 items-center justify-center rounded-xl border-2 border-[#E2D6C6] bg-[#FFF8EE] text-base font-black text-[#2B2A3B]">
                                  {grapheme}
                                </span>
                                <div className="min-w-0">
                                  <p className="flex flex-wrap items-center gap-x-1.5 text-sm font-extrabold leading-tight text-[#2B2A3B]">
                                    <span>
                                      {phoneme.label} {phoneme.ipa}
                                    </span>
                                    <span className="font-semibold text-[#8A7A6C]">
                                      — {phoneme.exampleWord} {phoneme.emoji}
                                    </span>
                                    {hasCustom && (
                                      <span className="rounded-full bg-[#DCFCE7] px-1.5 py-0.5 text-[10px] font-black text-[#166534]">
                                        Custom ✓
                                      </span>
                                    )}
                                  </p>
                                  {isRecordingThis && (
                                    <p className="mt-0.5 text-xs font-black text-[#E5484D]">
                                      ● Recording… {formatElapsed(elapsedMs)}
                                    </p>
                                  )}
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handlePlay(phoneme)}
                                  disabled={anyRecording}
                                  className="btn-3d rounded-xl border-2 border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1.5 text-xs font-extrabold text-[#2563EB] disabled:cursor-default disabled:opacity-45"
                                  style={{ ['--btn-depth' as string]: '#93C5FD' }}
                                >
                                  ▶ Play
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    isRecordingThis
                                      ? stopRecording()
                                      : void startRecording(phoneme.id)
                                  }
                                  disabled={
                                    (anyRecording && !isRecordingThis) ||
                                    (isStarting && !isRecordingThis)
                                  }
                                  className={`btn-3d rounded-xl border-2 px-2.5 py-1.5 text-xs font-extrabold disabled:cursor-default disabled:opacity-45 ${
                                    isRecordingThis
                                      ? 'border-[#FCA5A5] bg-[#EF4444] text-white'
                                      : 'border-[#FBCFE8] bg-[#FDF2F8] text-[#BE185D]'
                                  }`}
                                  style={{
                                    ['--btn-depth' as string]: isRecordingThis
                                      ? '#B91C1C'
                                      : '#F9A8D4',
                                  }}
                                >
                                  {isRecordingThis ? '⏹ Stop' : '🎙️ Record'}
                                </button>
                                {hasCustom && (
                                  <button
                                    type="button"
                                    onClick={() => void handleResetOne(phoneme.id)}
                                    disabled={anyRecording}
                                    aria-label={`Reset ${phoneme.label} to bundled voice`}
                                    className="btn-3d rounded-xl border-2 border-[#E2E8F0] bg-white px-2 py-1.5 text-xs font-extrabold text-[#64748B] disabled:cursor-default disabled:opacity-45"
                                    style={{ ['--btn-depth' as string]: '#CBD5E1' }}
                                  >
                                    ↺
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <div className="space-y-3">
                  <ToggleRow
                    label="Auto-blend on slide"
                    description="When your child slides left-to-right across the whole word, read it aloud automatically."
                    checked={settings.autoBlendOnSlide}
                    onToggle={() =>
                      onSettingsChange({ autoBlendOnSlide: !settings.autoBlendOnSlide })
                    }
                  />
                  <ToggleRow
                    label="Tap adds to word"
                    description="Tapping a letter in the bank also drops it onto the word track."
                    checked={settings.tapAddsToWord}
                    onToggle={() => onSettingsChange({ tapAddsToWord: !settings.tapAddsToWord })}
                  />
                  <ToggleRow
                    label="Picture hints"
                    description="Show little picture clues (like 🍎 for apple) on letter tiles and sound pills."
                    checked={settings.showPictureHints}
                    onToggle={() =>
                      onSettingsChange({ showPictureHints: !settings.showPictureHints })
                    }
                  />
                  <ToggleRow
                    label="UPPERCASE letters (ABC)"
                    description="Switch between ABC and abc everywhere. Also synced with the header toggle."
                    checked={settings.isUppercase}
                    onToggle={() => onSettingsChange({ isUppercase: !settings.isUppercase })}
                  />
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
