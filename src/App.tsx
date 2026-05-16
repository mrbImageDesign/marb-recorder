/**
 * MRB Recorder — graba audio del micrófono, exporta MP3 y transcribe con Gemini.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  Square,
  Play,
  Download,
  Loader2,
  Trash2,
  Copy,
  Check,
  FileText,
  Sparkles,
  Upload,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import lamejs from '@breezystack/lamejs';

// ---------- Helpers ----------

const fmtTime = (sec: number) => {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
};

const floatTo16BitPCM = (input: Float32Array): Int16Array => {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
};

const downmixToMono = (buffer: AudioBuffer): Float32Array => {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const out = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) out[i] = (left[i] + right[i]) / 2;
  return out;
};

const encodeMp3 = async (blob: Blob, kbps = 128): Promise<Blob> => {
  const arrayBuffer = await blob.arrayBuffer();
  const AC = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext;
  const ctx = new AC();
  const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
  ctx.close();

  const mono = downmixToMono(audioBuffer);
  const samples = floatTo16BitPCM(mono);
  const sampleRate = audioBuffer.sampleRate;

  const encoder = new lamejs.Mp3Encoder(1, sampleRate, kbps);
  const blockSize = 1152;
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < samples.length; i += blockSize) {
    const chunk = samples.subarray(i, i + blockSize);
    const buf = encoder.encodeBuffer(chunk);
    if (buf.length > 0) chunks.push(buf);
  }
  const tail = encoder.flush();
  if (tail.length > 0) chunks.push(tail);

  return new Blob(chunks, { type: 'audio/mp3' });
};

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = reader.result as string;
      resolve(dataUrl.split(',')[1] || '');
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const filenameNow = (ext: string) => {
  const d = new Date();
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `grabacion_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(
    d.getHours(),
  )}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.${ext}`;
};

// ---------- Component ----------

export default function App() {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [rawBlob, setRawBlob] = useState<Blob | null>(null);
  const [mp3Blob, setMp3Blob] = useState<Blob | null>(null);
  const [encoding, setEncoding] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transcript, setTranscript] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [level, setLevel] = useState(0);

  const [uploadName, setUploadName] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopMeter();
      stopStream();
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  const stopMeter = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    analyserRef.current = null;
    setLevel(0);
  };

  const startMeter = (stream: MediaStream) => {
    const AC = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext;
    const ctx = new AC();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    audioCtxRef.current = ctx;
    analyserRef.current = analyser;

    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      setLevel(Math.min(1, rms * 2.5));
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
  };

  const handleStart = async () => {
    setError(null);
    setTranscript('');
    setMp3Blob(null);
    setRawBlob(null);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    chunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      startMeter(stream);

      // Detect best supported mime type
      const candidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
      ];
      const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        const type = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type });
        setRawBlob(blob);
        setAudioUrl(URL.createObjectURL(blob));
        stopMeter();
        stopStream();

        // Encode to MP3 in background
        setEncoding(true);
        try {
          const mp3 = await encodeMp3(blob);
          setMp3Blob(mp3);
        } catch (err: any) {
          console.error(err);
          setError(`No se pudo codificar a MP3: ${err?.message || err}`);
        } finally {
          setEncoding(false);
        }
      };

      recorder.start(250);
      setIsRecording(true);
      setElapsed(0);
      const t0 = Date.now();
      timerRef.current = window.setInterval(() => {
        setElapsed((Date.now() - t0) / 1000);
      }, 200);
    } catch (err: any) {
      console.error(err);
      setError(
        err?.name === 'NotAllowedError'
          ? 'Permiso de micrófono denegado. Concédelo en el navegador y vuelve a intentarlo.'
          : `No se pudo iniciar la grabación: ${err?.message || err}`,
      );
      stopMeter();
      stopStream();
    }
  };

  const handleStop = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    mediaRecorderRef.current?.stop();
    setIsRecording(false);
  };

  const handleDiscard = () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setRawBlob(null);
    setMp3Blob(null);
    setTranscript('');
    setError(null);
    setElapsed(0);
    setUploadName(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handlePickFile = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setError(null);
    setTranscript('');
    setMp3Blob(null);
    setRawBlob(null);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setElapsed(0);

    try {
      const blob = file.slice(0, file.size, file.type || 'audio/mpeg');
      setRawBlob(blob);
      setAudioUrl(URL.createObjectURL(blob));
      setUploadName(file.name);

      // Si ya es MP3 lo reusamos directamente; si no, intentamos transcodificar
      const isMp3 = /audio\/(mpeg|mp3)/i.test(file.type) || /\.mp3$/i.test(file.name);
      if (isMp3) {
        setMp3Blob(blob);
      } else {
        setEncoding(true);
        try {
          const mp3 = await encodeMp3(blob);
          setMp3Blob(mp3);
        } catch (err: any) {
          console.error(err);
          // No es fatal: se podrá transcribir con el formato original aunque no haya MP3
          setError(
            `No se pudo convertir a MP3 (${err?.message || err}). Aun así puedes transcribirlo.`,
          );
        } finally {
          setEncoding(false);
        }
      }
    } catch (err: any) {
      console.error(err);
      setError(`No se pudo cargar el archivo: ${err?.message || err}`);
    } finally {
      // Permitir volver a seleccionar el mismo archivo
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadMp3 = () => {
    if (!mp3Blob) return;
    downloadBlob(mp3Blob, filenameNow('mp3'));
  };

  const handleTranscribe = async () => {
    if (!mp3Blob && !rawBlob) return;
    setTranscribing(true);
    setError(null);
    try {
      const blob = mp3Blob || rawBlob!;
      const mimeType = mp3Blob ? 'audio/mp3' : blob.type || 'audio/webm';
      const base64 = await blobToBase64(blob);
      const res = await fetch('/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio: base64, mimeType }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error en /transcribe');
      setTranscript(data.text || '(sin contenido)');
    } catch (err: any) {
      console.error(err);
      setError(err?.message || 'Error al transcribir.');
    } finally {
      setTranscribing(false);
    }
  };

  const handleCopy = async () => {
    if (!transcript) return;
    await navigator.clipboard.writeText(transcript);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownloadTxt = () => {
    if (!transcript) return;
    downloadBlob(new Blob([transcript], { type: 'text/plain' }), filenameNow('txt'));
  };

  // ---------- Render ----------

  const hasAudio = !!audioUrl;

  return (
    <div className="min-h-screen flex flex-col items-center justify-start py-12 px-6 bg-[#050505] text-white">
      <header className="w-full max-w-3xl flex items-center gap-3 mb-10">
        <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-cyan-500 to-cyan-700 flex items-center justify-center shadow-lg shadow-cyan-500/30">
          <Mic className="w-5 h-5" />
        </div>
        <div>
          <h1 className="text-xl font-bold leading-none">MRB Recorder</h1>
          <span className="text-[10px] font-semibold text-cyan-400 uppercase tracking-widest">
            Grabar · MP3 · Transcribir
          </span>
        </div>
      </header>

      <main className="w-full max-w-3xl flex flex-col gap-6">
        {/* Error */}
        <AnimatePresence>
          {error && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="bg-red-500/10 border border-red-500/40 text-red-300 rounded-xl p-4 text-sm"
            >
              {error}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Recorder */}
        <section className="bg-white/5 border border-white/10 rounded-3xl p-10 flex flex-col items-center gap-8">
          {/* Visualizer */}
          <div className="w-full h-24 flex items-end justify-center gap-1.5">
            {Array.from({ length: 40 }).map((_, i) => {
              const center = 19.5;
              const dist = Math.abs(i - center) / center;
              const factor = (1 - dist * 0.6) * (isRecording ? level : 0);
              const h = 6 + factor * 90;
              return (
                <div
                  key={i}
                  className="w-1.5 rounded-full transition-all duration-75"
                  style={{
                    height: `${h}px`,
                    background: isRecording
                      ? `rgba(34, 211, 238, ${0.4 + factor * 0.6})`
                      : 'rgba(255,255,255,0.1)',
                  }}
                />
              );
            })}
          </div>

          {/* Timer */}
          <div className="font-mono text-5xl font-bold tracking-tight tabular-nums">
            {fmtTime(elapsed)}
          </div>

          {/* Main button */}
          <div className="flex items-center gap-4">
            {!isRecording ? (
              <button
                onClick={handleStart}
                className="w-20 h-20 rounded-full bg-red-500 hover:bg-red-600 flex items-center justify-center transition-all shadow-xl shadow-red-500/30"
                title="Empezar grabación"
              >
                <Mic className="w-8 h-8" />
              </button>
            ) : (
              <button
                onClick={handleStop}
                className="recording-pulse w-20 h-20 rounded-full bg-red-500 hover:bg-red-600 flex items-center justify-center transition-all"
                title="Detener grabación"
              >
                <Square className="w-7 h-7 fill-current" />
              </button>
            )}
          </div>

          <p className="text-xs text-white/40 uppercase tracking-widest">
            {isRecording ? 'Grabando…' : hasAudio ? 'Listo' : 'Pulsa para grabar'}
          </p>

          {/* Subir archivo */}
          {!isRecording && (
            <div className="w-full flex flex-col items-center gap-2 pt-2 border-t border-white/5">
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.webm,.mp4,.mov,.amr,.aiff,.wma,.3gp"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                onClick={handlePickFile}
                className="flex items-center gap-2 px-4 py-2 bg-white/5 hover:bg-white/10 border border-white/10 rounded-full text-xs font-semibold uppercase tracking-wider text-white/70 transition-all"
                title="Subir un archivo de audio para transcribir"
              >
                <Upload className="w-3.5 h-3.5" /> Subir archivo
              </button>
              {uploadName && (
                <span className="text-[10px] text-white/40 truncate max-w-xs" title={uploadName}>
                  {uploadName}
                </span>
              )}
              <span className="text-[9px] text-white/25 uppercase tracking-widest">
                MP3 · WAV · M4A · AAC · OGG · OPUS · FLAC · WEBM · MP4
              </span>
            </div>
          )}
        </section>

        {/* Playback + actions */}
        <AnimatePresence>
          {hasAudio && !isRecording && (
            <motion.section
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="bg-white/5 border border-white/10 rounded-3xl p-6 flex flex-col gap-4"
            >
              <div className="flex items-center gap-3 text-white/60">
                <Play className="w-4 h-4" />
                <span className="text-sm font-semibold uppercase tracking-wider">
                  Reproducir grabación
                </span>
              </div>
              <audio src={audioUrl!} controls className="w-full" />

              <div className="flex flex-wrap gap-3 pt-2">
                <button
                  onClick={handleDownloadMp3}
                  disabled={!mp3Blob || encoding}
                  className="flex items-center gap-2 px-5 py-3 bg-cyan-500 hover:bg-cyan-600 disabled:bg-white/10 disabled:text-white/30 rounded-full text-sm font-bold transition-all shadow-lg shadow-cyan-500/20"
                >
                  {encoding ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Codificando MP3…
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" /> Descargar MP3
                    </>
                  )}
                </button>

                <button
                  onClick={handleTranscribe}
                  disabled={transcribing || (!mp3Blob && !rawBlob)}
                  className="flex items-center gap-2 px-5 py-3 bg-white/5 hover:bg-white/10 border border-white/10 rounded-full text-sm font-bold transition-all"
                >
                  {transcribing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Transcribiendo…
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4 text-cyan-400" /> Transcribir con Gemini
                    </>
                  )}
                </button>

                <button
                  onClick={handleDiscard}
                  className="flex items-center gap-2 px-5 py-3 bg-white/5 hover:bg-red-500/10 border border-white/10 hover:border-red-500/40 rounded-full text-sm font-bold text-white/60 hover:text-red-300 transition-all ml-auto"
                >
                  <Trash2 className="w-4 h-4" /> Descartar
                </button>
              </div>
            </motion.section>
          )}
        </AnimatePresence>

        {/* Transcript */}
        <AnimatePresence>
          {transcript && (
            <motion.section
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="bg-white/5 border border-white/10 rounded-3xl p-6 flex flex-col gap-4"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3 text-white/60">
                  <FileText className="w-4 h-4" />
                  <span className="text-sm font-semibold uppercase tracking-wider">
                    Transcripción
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleCopy}
                    className="flex items-center gap-2 px-3 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-semibold transition-all"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3 h-3 text-cyan-400" /> Copiado
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" /> Copiar
                      </>
                    )}
                  </button>
                  <button
                    onClick={handleDownloadTxt}
                    className="flex items-center gap-2 px-3 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-semibold transition-all"
                  >
                    <Download className="w-3 h-3" /> .txt
                  </button>
                </div>
              </div>
              <div className="bg-black/30 rounded-2xl p-5 text-sm leading-relaxed whitespace-pre-wrap custom-scrollbar max-h-96 overflow-y-auto">
                {transcript}
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      <footer className="text-[10px] text-white/20 mt-12 uppercase tracking-widest">
        MRB Studio · {new Date().getFullYear()}
      </footer>
    </div>
  );
}
