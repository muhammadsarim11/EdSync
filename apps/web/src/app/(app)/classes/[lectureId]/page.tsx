"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { CohortChatPanel } from "@/components/cohort-chat-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ApiError,
  endLiveClass,
  getLecture,
  joinLiveClass,
  startLiveClass,
} from "@/lib/api";
import { formatMegabytes } from "@/lib/media";
import {
  isRecordingSupported,
  useClassRecorder,
} from "@/hooks/use-class-recorder";

function errorMessage(err: unknown) {
  return err instanceof ApiError || err instanceof Error
    ? err.message
    : "Something went wrong. Please try again.";
}

export default function LiveClassPage() {
  const { lectureId } = useParams<{ lectureId: string }>();
  const queryClient = useQueryClient();

  const lectureQuery = useQuery({
    queryKey: ["lecture", lectureId],
    queryFn: () => getLecture(lectureId),
    // Before the class: check every 10s for the instructor starting it.
    // During the class: keep checking (every 15s) so everyone sees it end -
    // the call itself lives in Daily's iframe, which doesn't tell this page.
    // Once it has ended there is nothing left to wait for.
    refetchInterval: (query) => {
      const status = query.state.data?.data.lecture.liveStatus;
      if (status === "ended") return false;
      return status === "live" ? 15_000 : 10_000;
    },
  });
  const lecture = lectureQuery.data?.data.lecture;

  const start = useMutation({
    mutationFn: () => startLiveClass(lectureId),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["lecture", lectureId] }),
  });
  const join = useMutation({ mutationFn: () => joinLiveClass(lectureId) });
  const recorder = useClassRecorder();
  const end = useMutation({
    // A running recording is finished first, then uploaded once the class
    // has ended (the API refuses recording uploads while a class is live).
    mutationFn: async () => {
      const recording = await recorder.stop();
      const result = await endLiveClass(lectureId);
      if (recording) void recorder.upload(lectureId);
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lecture", lectureId] });
      queryClient.invalidateQueries({ queryKey: ["lectures"] });
    },
  });

  // Join automatically once the class is live (the token is minted per join).
  const isLive = lecture?.liveStatus === "live";
  const { mutate: joinMutate, isIdle: joinIdle } = join;
  const startData = start.data;
  useEffect(() => {
    if (isLive && joinIdle && !startData) joinMutate();
  }, [isLive, joinIdle, joinMutate, startData]);

  // Only trust a join while the class is live (it may have just been ended).
  const session = isLive
    ? (start.data?.data.join ?? join.data?.data.join)
    : undefined;

  if (lectureQuery.isLoading) return <Skeleton className="h-96 w-full" />;
  if (!lecture) {
    return (
      <Alert variant="destructive">
        <AlertDescription>Class not found.</AlertDescription>
      </Alert>
    );
  }

  const error = start.error ?? join.error ?? end.error;

  return (
    <div className="flex flex-1 flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <Link
            href={`/cohorts/${lecture.cohortId}`}
            className="text-muted-foreground text-sm underline underline-offset-4"
          >
            Back to cohort
          </Link>
          <h1 className="text-2xl font-semibold">{lecture.title}</h1>
        </div>
        {session?.isOwner && (
          <div className="flex items-center gap-2">
            <RecordButton recorder={recorder} />
            <Button
              variant="destructive"
              disabled={end.isPending}
              onClick={() => end.mutate()}
            >
              {end.isPending ? "Ending…" : "End class"}
            </Button>
          </div>
        )}
      </div>

      <RecordingStatus
        recorder={recorder}
        onRetry={() => recorder.upload(lectureId)}
      />

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(error)}</AlertDescription>
        </Alert>
      )}

      <div className="grid flex-1 gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="bg-muted flex aspect-video min-h-80 items-center justify-center overflow-hidden rounded-lg border">
          {session ? (
            <iframe
              title={lecture.title}
              src={`${session.roomUrl}?t=${session.token}`}
              allow="camera; microphone; fullscreen; display-capture; autoplay"
              className="size-full"
            />
          ) : lecture.liveStatus === "ended" ? (
            <p className="text-muted-foreground text-sm">
              This class has ended.
            </p>
          ) : isLive ? (
            <p className="text-muted-foreground text-sm">Joining…</p>
          ) : (
            <div className="flex flex-col items-center gap-3 p-6 text-center">
              <p className="text-muted-foreground text-sm">
                The class has not started yet.
              </p>
              <StartButton
                pending={start.isPending}
                onStart={() => start.mutate()}
              />
            </div>
          )}
        </div>

        <CohortChatPanel
          cohortId={lecture.cohortId}
          title="Class chat"
          messagesClassName="h-80 lg:h-[28rem]"
        />
      </div>
    </div>
  );
}

function StartButton({
  pending,
  onStart,
}: {
  pending: boolean;
  onStart: () => void;
}) {
  return (
    <Button disabled={pending} onClick={onStart}>
      {pending ? "Starting…" : "Start class"}
    </Button>
  );
}

type Recorder = ReturnType<typeof useClassRecorder>;

function useElapsed(startedAt: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  if (!startedAt) return "0:00";
  const total = Math.max(0, Math.floor((now - startedAt) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

function RecordButton({ recorder }: { recorder: Recorder }) {
  const elapsed = useElapsed(recorder.startedAt);
  if (!isRecordingSupported()) return null;
  if (recorder.state === "recording") {
    return (
      <Button variant="outline" onClick={() => void recorder.stop()}>
        <span className="mr-1 inline-block size-2 animate-pulse rounded-full bg-red-600" />
        Stop recording ({elapsed} · {formatMegabytes(recorder.bytes)})
      </Button>
    );
  }
  if (recorder.state === "idle") {
    return (
      <Button variant="outline" onClick={() => void recorder.start()}>
        Record class
      </Button>
    );
  }
  return null;
}

function RecordingStatus({
  recorder,
  onRetry,
}: {
  recorder: Recorder;
  onRetry: () => void;
}) {
  const messages: Partial<Record<Recorder["state"], string>> = {
    recording:
      "Recording this tab. Keep this tab open until you end the class; the recording uploads automatically after End class.",
    stopped:
      "Recording saved in this browser. It uploads automatically when you end the class - don't close this tab.",
    uploading: `Uploading recording… ${recorder.progress}%. Don't close this tab.`,
    uploaded:
      "Recording uploaded. Students will see it on the lecture once Cloudinary finishes processing (a few minutes).",
  };
  const text = messages[recorder.state];

  return (
    <>
      {recorder.notice && (
        <Alert>
          <AlertDescription>{recorder.notice}</AlertDescription>
        </Alert>
      )}
      {text && (
        <Alert>
          <AlertDescription>{text}</AlertDescription>
        </Alert>
      )}
      {recorder.error && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{recorder.error}</span>
            {recorder.state === "failed" && (
              <>
                <Button size="sm" variant="outline" onClick={onRetry}>
                  Retry upload
                </Button>
                <Button size="sm" variant="outline" onClick={recorder.download}>
                  Download recording
                </Button>
              </>
            )}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
