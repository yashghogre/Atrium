import { useEffect, useRef, useState } from "react";

type Phase = "idle" | "starting" | "recording" | "recorded" | "saving";

interface RecordedClip {
  blob: Blob;
  durationMs: number;
  url: string;
}

interface VoiceRecorderProps {
  onClose: () => void;
  onSave: (blob: Blob, durationMs: number) => Promise<boolean>;
}

const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
];

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function recordingErrorMessage(error: unknown): string {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name)
      : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
    return "Microphone access was denied. Allow microphone access in your browser and try again.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone was found. Connect a microphone and try again.";
  }
  if (name === "NotSupportedError") {
    return "Recording isn't supported in this browser or no microphone is available.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The microphone could not be started. It may be in use by another app.";
  }
  return "Couldn't start recording. Check your microphone and try again.";
}

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type));
}

/** In-app voice note recorder: record, stop, preview, then save onto a voice Card. */
export function VoiceRecorder({ onClose, onSave }: VoiceRecorderProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [recorded, setRecorded] = useState<RecordedClip | null>(null);

  const mountedRef = useRef(true);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startTimeRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordedUrlRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.ondataavailable = null;
        try {
          recorder.stop();
        } catch {
          // Recorder already stopped.
        }
      }
      const stream = streamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        streamRef.current = null;
      }
      if (recordedUrlRef.current) {
        URL.revokeObjectURL(recordedUrlRef.current);
        recordedUrlRef.current = null;
      }
    };
  }, []);

  function clearTimer(): void {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  function stopStream(): void {
    const stream = streamRef.current;
    if (!stream) return;
    for (const track of stream.getTracks()) track.stop();
    streamRef.current = null;
  }

  function revokePreview(): void {
    if (recordedUrlRef.current) {
      URL.revokeObjectURL(recordedUrlRef.current);
      recordedUrlRef.current = null;
    }
  }

  async function startRecording(): Promise<void> {
    setError(null);
    revokePreview();
    setRecorded(null);
    setElapsedMs(0);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("Recording isn't available in this browser.");
      return;
    }
    setPhase("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (!mountedRef.current) return;
      setPhase("idle");
      setError(recordingErrorMessage(err));
      return;
    }
    if (!mountedRef.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    streamRef.current = stream;
    const mimeType = pickMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      stopStream();
      setPhase("idle");
      setError("Couldn't start recording. Check your microphone and try again.");
      return;
    }
    chunksRef.current = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onerror = () => {
      clearTimer();
      stopStream();
      recorderRef.current = null;
      if (!mountedRef.current) return;
      setPhase("idle");
      setError("Recording failed. Please try again.");
    };
    recorder.onstop = () => {
      const durationMs = Math.max(0, Math.round(performance.now() - startTimeRef.current));
      const outputType = recorder.mimeType || mimeType || "audio/webm";
      const blob = new Blob(chunksRef.current, { type: outputType });
      chunksRef.current = [];
      recorderRef.current = null;
      if (!mountedRef.current) return;
      if (blob.size === 0) {
        setPhase("idle");
        setError("The recording was empty. Please try again.");
        return;
      }
      const url = URL.createObjectURL(blob);
      recordedUrlRef.current = url;
      setRecorded({ blob, durationMs, url });
      setPhase("recorded");
    };
    recorderRef.current = recorder;
    startTimeRef.current = performance.now();
    try {
      recorder.start(250);
    } catch {
      stopStream();
      recorderRef.current = null;
      setPhase("idle");
      setError("Couldn't start recording. Check your microphone and try again.");
      return;
    }
    setPhase("recording");
    timerRef.current = setInterval(() => {
      if (!mountedRef.current) return;
      setElapsedMs(performance.now() - startTimeRef.current);
    }, 200);
  }

  function stopRecording(): void {
    clearTimer();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Recorder already stopped.
      }
    }
    stopStream();
  }

  async function saveRecording(): Promise<void> {
    if (!recorded || phase === "saving") return;
    setError(null);
    setPhase("saving");
    const ok = await onSave(recorded.blob, recorded.durationMs);
    if (!mountedRef.current) return;
    if (ok) {
      revokePreview();
      setRecorded(null);
      onClose();
      return;
    }
    setPhase("recorded");
    setError("Couldn't save the voice note. Please try again.");
  }

  function cancel(): void {
    clearTimer();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        // Recorder already stopped.
      }
    }
    recorderRef.current = null;
    stopStream();
    revokePreview();
    onClose();
  }

  return (
    <section
      className="voiceRecorder"
      role="dialog"
      aria-label="Voice note recorder"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header className="voiceRecorderHead">
        <h2>Voice note</h2>
        <button
          type="button"
          className="voiceRecorderClose"
          aria-label="Close voice recorder"
          onClick={cancel}
        >
          ×
        </button>
      </header>

      {phase === "idle" || phase === "starting" ? (
        <>
          <p className="voiceHint">Record a spoken note. It saves on this board as a voice card.</p>
          <div className="voiceActions">
            <button
              type="button"
              className="voiceBtn voicePrimary"
              onClick={() => void startRecording()}
              disabled={phase === "starting"}
            >
              {phase === "starting" ? "Starting…" : "Record"}
            </button>
            <button type="button" className="voiceBtn" onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {phase === "recording" ? (
        <>
          <p className="voiceStatus" role="status">
            Recording… {formatElapsed(elapsedMs)}
          </p>
          <div className="voiceActions">
            <button type="button" className="voiceBtn voiceStop" onClick={stopRecording}>
              Stop
            </button>
            <button type="button" className="voiceBtn" onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {phase === "recorded" || phase === "saving" ? (
        <>
          <p className="voiceStatus" role="status">
            Recording ready · {formatElapsed(recorded?.durationMs ?? 0)}
          </p>
          {recorded ? (
            // biome-ignore lint/a11y/useMediaCaption: voice notes have no caption track and no transcript in v0.1.0
            <audio
              className="mediaAudio"
              src={recorded.url}
              controls
              preload="metadata"
              aria-label="Recording preview"
            />
          ) : null}
          <div className="voiceActions">
            <button
              type="button"
              className="voiceBtn voicePrimary"
              onClick={() => void saveRecording()}
              disabled={phase === "saving" || !recorded}
            >
              {phase === "saving" ? "Saving…" : "Save voice note"}
            </button>
            <button
              type="button"
              className="voiceBtn"
              onClick={() => void startRecording()}
              disabled={phase === "saving"}
            >
              Record again
            </button>
            <button
              type="button"
              className="voiceBtn"
              onClick={cancel}
              disabled={phase === "saving"}
            >
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {error ? (
        <p className="voiceError" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
