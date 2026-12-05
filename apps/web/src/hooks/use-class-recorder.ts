"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  getRecordingUploadSignature,
  uploadRecordingToCloudinary,
} from "@/lib/api";
import { MAX_RECORDING_BYTES } from "@/lib/media";

// Records a live class in the instructor's own browser ($0: no media server).
// The instructor shares this tab (Daily's call is inside it); their mic is
// mixed in because tab audio only carries the other participants. Bitrates
// are kept low so an hour stays well under Cloudinary's 100 MB free limit
// (~180 kbps ≈ 80 MB/hour) - fine for slides, code and faces.
const VIDEO_BITS_PER_SECOND = 150_000;
const AUDIO_BITS_PER_SECOND = 32_000;
const CHUNK_MS = 5_000;
// Stop a little before the hard limit so the final chunk still fits.
const AUTO_STOP_BYTES = MAX_RECORDING_BYTES - 5 * 1024 * 1024;

export type RecorderState =
  "idle" | "recording" | "stopped" | "uploading" | "uploaded" | "failed";

const pickMimeType = () => {
  const candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
};

export const isRecordingSupported = () =>
  typeof window !== "undefined" &&
  typeof MediaRecorder !== "undefined" &&
  !!navigator.mediaDevices?.getDisplayMedia;

export function useClassRecorder() {
  const [state, setState] = useState<RecorderState>("idle");
  const [bytes, setBytes] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const bytesRef = useRef(0);
  const blobRef = useRef<Blob | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const stopWaitersRef = useRef<((blob: Blob | null) => void)[]>([]);

  const releaseDevices = useCallback(() => {
    streamsRef.current.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    streamsRef.current = [];
    audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
  }, []);

  // Never leave the screen share or mic running after leaving the page.
  useEffect(
    () => () => {
      if (recorderRef.current?.state === "recording")
        recorderRef.current.stop();
      releaseDevices();
    },
    [releaseDevices],
  );

  const stop = useCallback((): Promise<Blob | null> => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") {
      return Promise.resolve(blobRef.current);
    }
    return new Promise((resolve) => {
      stopWaitersRef.current.push(resolve);
      recorder.stop();
    });
  }, []);

  const start = useCallback(async () => {
    setError(null);
    setNotice(null);
    if (!isRecordingSupported()) {
      setError(
        "This browser can't record. Use Chrome or Edge on a computer, or record with OBS and upload the file.",
      );
      return;
    }

    let display: MediaStream;
    try {
      display = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 10, max: 15 },
          width: { max: 1280 },
          height: { max: 720 },
        },
        audio: true,
        // Chrome: offer "this tab" first, where the class is running.
        preferCurrentTab: true,
        selfBrowserSurface: "include",
      } as DisplayMediaStreamOptions);
    } catch {
      setError("Recording needs screen sharing. Pick this tab and try again.");
      return;
    }

    // The instructor's own voice is not in the tab's audio, so mix the mic in.
    let mic: MediaStream | null = null;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setNotice(
        "Microphone blocked: your own voice won't be in the recording.",
      );
    }

    streamsRef.current = mic ? [display, mic] : [display];
    const tracks: MediaStreamTrack[] = [...display.getVideoTracks()];
    const audioSources = [display, mic].filter(
      (s): s is MediaStream => !!s && s.getAudioTracks().length > 0,
    );
    if (audioSources.length > 0) {
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const destination = ctx.createMediaStreamDestination();
      audioSources.forEach((s) =>
        ctx.createMediaStreamSource(s).connect(destination),
      );
      tracks.push(...destination.stream.getAudioTracks());
    }

    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(new MediaStream(tracks), {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
    });
    recorderRef.current = recorder;
    chunksRef.current = [];
    bytesRef.current = 0;
    blobRef.current = null;
    setBytes(0);

    recorder.ondataavailable = (event) => {
      if (event.data.size === 0) return;
      chunksRef.current.push(event.data);
      bytesRef.current += event.data.size;
      setBytes(bytesRef.current);
      if (
        bytesRef.current >= AUTO_STOP_BYTES &&
        recorder.state === "recording"
      ) {
        setNotice(
          "Recording stopped at the 100 MB free-plan limit. It will upload when you end the class.",
        );
        recorder.stop();
      }
    };
    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, {
        type: recorder.mimeType || "video/webm",
      });
      chunksRef.current = [];
      blobRef.current = blob.size > 0 ? blob : null;
      releaseDevices();
      setStartedAt(null);
      setState(blobRef.current ? "stopped" : "idle");
      const waiters = stopWaitersRef.current;
      stopWaitersRef.current = [];
      waiters.forEach((resolve) => resolve(blobRef.current));
    };
    // "Stop sharing" in the browser bar ends the recording too.
    display.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (recorder.state === "recording") recorder.stop();
    });

    recorder.start(CHUNK_MS);
    setStartedAt(Date.now());
    setState("recording");
  }, [releaseDevices]);

  const upload = useCallback(async (lectureId: string) => {
    const blob = blobRef.current;
    if (!blob) return;
    setError(null);
    setProgress(0);
    setState("uploading");
    try {
      const file = new File([blob], `class-${lectureId}.webm`, {
        type: blob.type || "video/webm",
      });
      const { data } = await getRecordingUploadSignature(lectureId);
      await uploadRecordingToCloudinary(data.upload, file, setProgress);
      blobRef.current = null;
      setState("uploaded");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
      setState("failed");
    }
  }, []);

  // Lets the instructor keep a copy if the upload keeps failing.
  const download = useCallback(() => {
    const blob = blobRef.current;
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `class-recording-${new Date().toISOString().slice(0, 10)}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, []);

  // Recording, or a finished recording not uploaded yet, would be lost.
  const hasUnsavedRecording =
    state === "recording" ||
    state === "stopped" ||
    state === "uploading" ||
    state === "failed";

  useEffect(() => {
    if (!hasUnsavedRecording) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsavedRecording]);

  return {
    state,
    bytes,
    startedAt,
    progress,
    error,
    notice,
    start,
    stop,
    upload,
    download,
  };
}
