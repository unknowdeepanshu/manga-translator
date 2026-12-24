"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Card, Feedback } from "@/components/ui";

interface SelectedFile {
  id: string;
  file: File;
  previewUrl: string;
}

interface JobImageState {
  image_id: string;
  status: string;
  progress: number;
  error?: string;
}

interface JobState {
  job_id: string;
  status: string;
  credits_remaining?: number;
  images: JobImageState[];
}

const TARGET_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "pt", label: "Português" },
  { code: "it", label: "Italiano" },
  { code: "id", label: "Bahasa Indonesia" },
  { code: "vi", label: "Tiếng Việt" },
  { code: "th", label: "ไทย" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
  { code: "zh-CN", label: "中文" },
] as const;

const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const POLL_INTERVAL_MS = 3000;

export function UploadPanel({ onJobFinished }: { onJobFinished?: () => void }) {
  const [selected, setSelected] = useState<SelectedFile[]>([]);
  const [targetLang, setTargetLang] = useState<string>("en");
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [job, setJob] = useState<JobState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const busy = uploadPercent !== null || (job !== null && (job.status === "queued" || job.status === "processing"));

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const addFiles = useCallback((files: FileList | File[]) => {
    const accepted: SelectedFile[] = [];
    for (const file of Array.from(files)) {
      if (!ACCEPTED_TYPES.includes(file.type)) {
        setError(`"${file.name}" is not a supported image (use JPG, PNG or WebP).`);
        continue;
      }
      accepted.push({ id: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file) });
    }
    if (accepted.length) {
      setError(null);
      setSelected((prev) => [...prev, ...accepted]);
    }
  }, []);

  function removeFile(id: string) {
    setSelected((prev) => {
      const found = prev.find((f) => f.id === id);
      if (found) URL.revokeObjectURL(found.previewUrl);
      return prev.filter((f) => f.id !== id);
    });
  }

  const pollJob = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/translate?jobId=${encodeURIComponent(jobId)}`);
        const data = (await res.json().catch(() => ({}))) as JobState & { error?: string };
        if (res.status === 401) {
          stopPolling();
          setNeedsSignIn(true);
          return;
        }
        if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
        setJob(data);
        if (data.status !== "queued" && data.status !== "processing") {
          stopPolling();
          onJobFinished?.();
        }
      } catch (e) {
        stopPolling();
        setError(e instanceof Error ? e.message : "Failed to fetch job status.");
      }
    },
    [onJobFinished, stopPolling]
  );

  function submit() {
    if (!selected.length || busy) return;
    setError(null);
    setNeedsSignIn(false);
    setJob(null);
    setUploadPercent(0);

    const form = new FormData();
    selected.forEach((s) => form.append("images", s.file, s.file.name));
    form.append("target_lang", targetLang);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/translate");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        setUploadPercent(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      setUploadPercent(null);
      let data: JobState & { error?: string } = { job_id: "", status: "", images: [] };
      try {
        data = JSON.parse(xhr.responseText) as typeof data;
      } catch {
        /* handled below */
      }
      if (xhr.status === 401) {
        setNeedsSignIn(true);
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300 || !data.job_id) {
        setError(data.error ?? `Upload failed (${xhr.status}).`);
        return;
      }
      setJob(data);
      if (data.status === "queued" || data.status === "processing") {
        stopPolling();
        pollRef.current = setInterval(() => void pollJob(data.job_id), POLL_INTERVAL_MS);
      } else {
        onJobFinished?.();
      }
    };
    xhr.onerror = () => {
      setUploadPercent(null);
      setError("Upload failed — could not reach the website server. Is the backend running?");
    };
    xhr.send(form);
  }

  const resultUrl = (imageId: string) =>
    job ? `/api/translate?jobId=${encodeURIComponent(job.job_id)}&imageId=${encodeURIComponent(imageId)}&result=1` : "";

  return (
    <Card title="Translate images (testing)" className="mb-6">
      <p className="mb-4 text-sm text-slate-500">
        Upload manga/manhwa pages to run them through the same backend pipeline the Chrome
        extension uses. Jobs are charged per image from your account credits.
      </p>
      <Feedback error={error} />
      {needsSignIn ? (
        <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">
          You are signed out.{" "}
          <Link href="/login" className="font-medium underline">
            Sign in
          </Link>{" "}
          to translate.
        </p>
      ) : null}

      <div
        role="button"
        tabIndex={0}
        aria-label="Upload images: drag and drop files here or activate to browse"
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") inputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          addFiles(e.dataTransfer.files);
        }}
        className={`mb-4 cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          dragging ? "border-blue-500 bg-blue-50" : "border-slate-300 bg-slate-50 hover:border-slate-400"
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <p className="font-medium text-slate-700">Drag &amp; drop images here, or click to browse</p>
        <p className="mt-1 text-xs text-slate-400">JPG, PNG or WebP · multiple files supported</p>
      </div>

      {selected.length > 0 ? (
        <ul className="mb-4 grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6" aria-label="Selected images">
          {selected.map((s, i) => (
            <li key={s.id} className="group relative">
              {/* eslint-disable-next-line @next/next/no-img-element -- local blob previews */}
              <img
                src={s.previewUrl}
                alt={s.file.name}
                className="h-24 w-full rounded-lg object-cover"
              />
              {!busy ? (
                <button
                  type="button"
                  onClick={() => removeFile(s.id)}
                  aria-label={`Remove ${s.file.name}`}
                  className="absolute right-1 top-1 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white"
                >
                  ×
                </button>
              ) : null}
              <p className="mt-1 truncate text-[11px] text-slate-500" title={s.file.name}>
                #{i + 1} {s.file.name}
              </p>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="translate-target-lang" className="mb-1 block text-sm font-medium text-slate-700">
            Target language
          </label>
          <select
            id="translate-target-lang"
            value={targetLang}
            onChange={(e) => setTargetLang(e.target.value)}
            disabled={busy}
            className="rounded-lg border border-slate-300 px-3 py-2"
          >
            {TARGET_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={submit}
          disabled={busy || selected.length === 0}
          className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {uploadPercent !== null
            ? `Uploading… ${uploadPercent}%`
            : busy
              ? "Processing…"
              : `Translate ${selected.length || ""} ${selected.length === 1 ? "image" : "images"}`.trim()}
        </button>
      </div>

      {uploadPercent !== null ? (
        <div className="mt-4" role="progressbar" aria-valuenow={uploadPercent} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-2 overflow-hidden rounded bg-slate-200">
            <div className="h-full bg-blue-600 transition-all" style={{ width: `${uploadPercent}%` }} />
          </div>
          <p className="mt-1 text-xs text-slate-500">Uploading to the website server…</p>
        </div>
      ) : null}

      {job ? (
        <div className="mt-6">
          <p className="text-sm text-slate-600" role="status">
            Job <span className="font-mono">{job.job_id}</span> ·{" "}
            <span className="capitalize">{job.status.replaceAll("_", " ")}</span>
            {job.credits_remaining !== undefined ? ` · ${job.credits_remaining} credits remaining` : ""}
          </p>
          <ul className="mt-3 grid grid-cols-2 gap-4 md:grid-cols-3">
            {job.images.map((im, i) => (
              <li key={im.image_id} className="rounded-lg border border-slate-200 p-3">
                <p className="mb-2 truncate text-xs font-medium text-slate-600" title={im.image_id}>
                  #{i + 1} · <span className="capitalize">{im.status.replaceAll("_", " ")}</span>
                </p>
                {im.error ? <p className="text-xs text-red-600">{im.error}</p> : null}
                {im.status === "done" ? (
                  // eslint-disable-next-line @next/next/no-img-element -- authenticated result proxy URL
                  <img src={resultUrl(im.image_id)} alt={`Translated image ${i + 1}`} className="w-full rounded" />
                ) : (
                  <div className="flex h-24 items-center justify-center rounded bg-slate-100 text-xs text-slate-400">
                    {im.status === "failed" ? "Failed" : "Processing…"}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}
