import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { InlineError } from "@/components/ui/inline-error";

type Loaded = { key: string; url?: string; error?: string };

const centered = "flex h-full items-center justify-center p-4";

/** Shows an image, audio, video or PDF file from its bytes as a blob URL. */
export function MediaPreview({
  workspaceRoot,
  path,
  mime,
  refresh,
}: {
  workspaceRoot: string;
  path: string;
  mime: string;
  refresh: number;
}) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [attempt, setAttempt] = useState(0);
  const key = `${workspaceRoot}\n${path}\n${mime}\n${refresh}\n${attempt}`;
  useEffect(() => {
    let current = true;
    let url: string | undefined;
    void invoke<ArrayBuffer>("read_workspace_media", {
      workspaceRoot,
      path,
    }).then(
      (bytes) => {
        if (!current) return;
        url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setLoaded({ key, url });
      },
      (error: unknown) => current && setLoaded({ key, error: String(error) }),
    );
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [workspaceRoot, path, mime, key]);
  const shown = loaded?.key === key ? loaded : undefined;

  if (shown?.error)
    return (
      <div className="p-3">
        <InlineError
          compact
          message="Could not open this file."
          detail={shown.error}
          action={{
            label: "Try again",
            onClick: () => setAttempt((n) => n + 1),
          }}
        />
      </div>
    );
  if (!shown?.url)
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        Opening file…
      </p>
    );
  if (mime === "application/pdf")
    return <iframe title={path} src={shown.url} className="size-full" />;
  if (mime.startsWith("video/") || mime.startsWith("audio/")) {
    // biome-ignore-start lint/a11y/useMediaCaption: workspace files have no caption track to offer.
    const player = mime.startsWith("video/") ? (
      // aislop-ignore-next-line jsx-a11y/media-has-caption -- workspace files have no caption track to offer.
      <video controls src={shown.url} className="max-h-full max-w-full" />
    ) : (
      // aislop-ignore-next-line jsx-a11y/media-has-caption -- workspace files have no caption track to offer.
      <audio controls src={shown.url} className="w-full max-w-md" />
    );
    // biome-ignore-end lint/a11y/useMediaCaption: workspace files have no caption track to offer.
    return <div className={centered}>{player}</div>;
  }
  return (
    <div className={centered}>
      <img
        src={shown.url}
        alt={path}
        className="max-h-full max-w-full object-contain"
      />
    </div>
  );
}
