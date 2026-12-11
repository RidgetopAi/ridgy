import { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Square } from 'lucide-react';
import { api } from '../../api/client';
import { useUiStore } from '../../state/uiStore';

interface VoiceButtonProps {
  disabled?: boolean;
  onTranscript: (text: string) => void;
  onError?: (msg: string) => void;
}

function pickSupportedMimeType(): { mimeType: string; ext: string } {
  if (typeof MediaRecorder === 'undefined') {
    return { mimeType: 'audio/webm', ext: 'webm' };
  }
  const candidates = [
    { mimeType: 'audio/webm;codecs=opus', ext: 'webm' },
    { mimeType: 'audio/webm', ext: 'webm' },
    { mimeType: 'audio/mp4', ext: 'm4a' },
    { mimeType: 'audio/ogg;codecs=opus', ext: 'ogg' },
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
  }
  return { mimeType: 'audio/webm', ext: 'webm' };
}

export function VoiceButton({ disabled, onTranscript, onError }: VoiceButtonProps) {
  const token = useUiStore((s) => s.token);
  const [state, setState] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [seconds, setSeconds] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia) {
      onError?.('Microphone capture is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const { mimeType, ext } = pickSupportedMimeType();
      const recorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        const blob = new Blob(chunksRef.current, { type: mimeType.split(';')[0] });
        if (blob.size === 0 || !token) {
          setState('idle');
          return;
        }
        setState('transcribing');
        try {
          const res = await api.transcribeAudio(token, blob, `voice.${ext}`);
          if (res.text.trim()) {
            onTranscript(res.text.trim());
          }
        } catch (err) {
          onError?.(err instanceof Error ? err.message : 'Transcription failed');
        } finally {
          setState('idle');
          setSeconds(0);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setSeconds(0);
      setState('recording');
      timerRef.current = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Microphone permission denied');
      setState('idle');
    }
  }

  function stopRecording() {
    recorderRef.current?.stop();
  }

  if (state === 'transcribing') {
    return (
      <button
        type="button"
        disabled
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-sky-400"
        title="Transcribing with Gemini Audio…"
      >
        <Loader2 className="h-4 w-4 animate-spin" />
      </button>
    );
  }

  if (state === 'recording') {
    return (
      <button
        type="button"
        onClick={stopRecording}
        className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-rose-500 px-3 text-xs font-semibold text-white shadow-lg shadow-rose-500/30 transition hover:bg-rose-400"
        title="Stop recording & transcribe"
      >
        <Square className="h-3.5 w-3.5 fill-current" />
        <span>{seconds}s</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={startRecording}
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-300 transition hover:border-sky-400 hover:text-sky-300 disabled:opacity-40"
      title="Voice input (Gemini Audio STT)"
    >
      <Mic className="h-4 w-4" />
    </button>
  );
}
