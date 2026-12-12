"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import type { InstagramMedia } from "@/lib/meta/client";

type Account = { id: string; username: string };
const formats = {
  post: "Feed photo",
  reel: "Reel",
  photoStory: "Photo Story",
  videoStory: "Video Story",
  carousel: "Carousel",
} as const;
type Format = keyof typeof formats;
type Asset = { kind: "imageUrl" | "videoUrl"; url: string };
const blankAsset: Asset = { kind: "imageUrl", url: "" };
const field = "w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-accent";
const secondary = "rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-surface-hover disabled:opacity-50";
const primary = "rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50";

function message(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

function previewUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function Preview({ url, video, alt }: { url?: string; video?: boolean; alt: string }) {
  const source = url && previewUrl(url);
  if (!source) return <span className="text-xs text-muted">No preview</span>;
  if (video) return <video className="h-full w-full object-contain" src={source} aria-label={alt} controls preload="metadata" />;
  // Instagram and user-supplied CDN URLs are ephemeral and intentionally not proxied.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="h-full w-full object-cover" src={source} alt={alt} loading="lazy" referrerPolicy="no-referrer" />;
}

function Composer({ account, userId, onPublished }: { account: Account; userId: string; onPublished: (story: boolean) => void }) {
  const [format, setFormat] = useState<Format>("post");
  const [assets, setAssets] = useState<Asset[]>([blankAsset]);
  const [caption, setCaption] = useState("");
  const [pending, setPending] = useState<{ container?: string; children?: string[]; status: string }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const story = format === "photoStory" || format === "videoStory";
  const endpoint = `/api/instagram/content/publish?accountId=${encodeURIComponent(account.id)}`;
  const draftKey = `instagram-content:${userId}:${account.id}`;

  async function create(body: object) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result.container as string;
  }

  async function status(container: string) {
    const response = await fetch(`${endpoint}&container=${encodeURIComponent(container)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result.status as string;
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (assets.some((asset) => !previewUrl(asset.url))) {
      setError("Enter a direct HTTPS URL for every media item.");
      return;
    }
    await run(async () => {
      if (format === "carousel") {
        const children = [];
        for (const asset of assets) {
          children.push(await create({ type: "carousel-item", [asset.kind]: asset.url }));
        }
        setPending({ children, status: "IN_PROGRESS" });
        return;
      }
      const asset = assets[0];
      const container = await create({
        type: story ? "story" : format,
        [asset.kind]: asset.url,
        ...(!story && { caption }),
      });
      setPending({ container, status: "IN_PROGRESS" });
    });
  }

  async function check() {
    if (!pending) return;
    await run(async () => {
      if (pending.container) {
        const next = await status(pending.container);
        setPending({ ...pending, status: next });
        if (next === "PUBLISHED") onPublished(story);
      } else if (pending.children) {
        const states = await Promise.all(pending.children.map(status));
        const failure = states.find((state) => state === "ERROR" || state === "EXPIRED");
        if (failure) {
          setPending({ ...pending, status: failure });
        } else if (states.every((state) => state === "FINISHED")) {
          const container = await create({ type: "carousel", children: pending.children, caption });
          setPending({ container, status: "IN_PROGRESS" });
        } else {
          setNotice(`${states.filter((state) => state === "FINISHED").length} of ${states.length} carousel items ready.`);
        }
      }
    });
  }

  async function publish() {
    if (!pending?.container) return;
    await run(async () => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ container: pending.container }),
      });
      const result = await response.json();
      if (response.status === 409 && result.status) {
        setPending({ ...pending, status: result.status });
        if (result.status === "PUBLISHED") onPublished(story);
      } else if (!response.ok) {
        throw new Error(`${result.error} Check status before trying again.`);
      } else {
        setPending({ ...pending, status: "PUBLISHED" });
        setNotice(`Published to @${account.username}.`);
        onPublished(story);
      }
    });
  }

  function changeFormat(next: Format) {
    setFormat(next);
    setAssets(next === "carousel" ? [blankAsset, blankAsset] : [{
      ...blankAsset,
      kind: next === "reel" || next === "videoStory" ? "videoUrl" : "imageUrl",
    }]);
  }

  function moveSlide(index: number, offset: number) {
    const next = [...assets];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    setAssets(next);
  }

  function draft(load: boolean) {
    setError("");
    try {
      if (load) {
        const saved = sessionStorage.getItem(draftKey);
        if (!saved) { setNotice("No draft saved in this tab."); return; }
        const value = JSON.parse(saved) as { format: Format; assets: Asset[]; caption: string };
        setFormat(value.format);
        setAssets(value.assets);
        setCaption(value.caption);
        setNotice("Draft loaded.");
      } else {
        sessionStorage.setItem(draftKey, JSON.stringify({ format, assets, caption }));
        setNotice("Draft saved in this tab.");
      }
    } catch {
      setError("Draft storage is unavailable.");
    }
  }

  return (
    <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Create content</h2>
          <p className="text-sm text-muted">Publishing as @{account.username}</p>
        </div>
        <a className="text-sm font-medium text-accent" href={`/api/instagram/connect?publishingAccountId=${encodeURIComponent(account.id)}`}>Authorize publishing</a>
      </div>
      <form onSubmit={prepare} className="space-y-4">
        <fieldset disabled={busy || !!pending} className="space-y-4 disabled:opacity-70">
          <label className="block space-y-1.5 text-sm font-medium">
            <span>Format</span>
            <select className={field} value={format} onChange={(event) => changeFormat(event.target.value as Format)}>
              {Object.entries(formats).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {story && <p className="text-xs text-muted">Stories require an Instagram Business account.</p>}
          <p className="text-xs text-muted">Use direct HTTPS links that Instagram can fetch without signing in. Photos must be JPEGs.</p>
          {assets.map((asset, index) => (
            <div className="space-y-2 rounded-xl border border-border p-3" key={index}>
              <div className="flex flex-wrap items-end gap-2">
                {format === "carousel" && (
                  <label className="space-y-1 text-xs font-medium">
                    <span>Slide {index + 1} type</span>
                    <select className={field} value={asset.kind} onChange={(event) => setAssets(assets.map((item, i) => i === index ? { ...item, kind: event.target.value as Asset["kind"] } : item))}>
                      <option value="imageUrl">Photo</option><option value="videoUrl">Video</option>
                    </select>
                  </label>
                )}
                <label className="min-w-0 flex-1 space-y-1 text-xs font-medium">
                  <span>{asset.kind === "imageUrl" ? "Photo URL" : "Video URL"}</span>
                  <input type="url" required maxLength={4096} className={field} value={asset.url} placeholder="https://"
                    onChange={(event) => setAssets(assets.map((item, i) => i === index ? { ...item, url: event.target.value } : item))} />
                </label>
              </div>
              {format === "carousel" && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={secondary} disabled={index === 0} onClick={() => moveSlide(index, -1)} aria-label={`Move slide ${index + 1} up`}>↑</button>
                  <button type="button" className={secondary} disabled={index === assets.length - 1} onClick={() => moveSlide(index, 1)} aria-label={`Move slide ${index + 1} down`}>↓</button>
                  {assets.length > 2 && <button type="button" className={secondary} onClick={() => setAssets(assets.filter((_, i) => i !== index))} aria-label={`Remove slide ${index + 1}`}>Remove</button>}
                </div>
              )}
              {previewUrl(asset.url) && (
                <details className="text-xs text-muted">
                  <summary className="cursor-pointer py-1">Preview</summary>
                  <div className="mt-2 flex h-44 items-center justify-center overflow-hidden rounded-lg bg-background">
                    <Preview url={asset.url} video={asset.kind === "videoUrl"} alt={`Media preview ${index + 1}`} />
                  </div>
                </details>
              )}
            </div>
          ))}
          {format === "carousel" && assets.length < 20 && <button type="button" className={secondary} onClick={() => setAssets([...assets, blankAsset])}>Add slide</button>}
          {!story && (
            <label className="block space-y-1.5 text-sm font-medium">
              <span className="flex justify-between">Caption <span className="text-xs text-muted">{caption.length}/2,200</span></span>
              <textarea rows={3} maxLength={2200} className={field} value={caption} onChange={(event) => setCaption(event.target.value)} />
            </label>
          )}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          {!pending ? (
            <>
              <button type="submit" className={primary} disabled={busy}>Prepare for publishing</button>
              <button type="button" className={secondary} disabled={busy} onClick={() => draft(false)}>Save draft</button>
              <button type="button" className={secondary} disabled={busy} onClick={() => draft(true)}>Load draft</button>
            </>
          ) : (
            <>
              {pending.status === "FINISHED" && <button type="button" className={primary} disabled={busy} onClick={publish}>Publish now</button>}
              {["FINISHED", "IN_PROGRESS"].includes(pending.status) && <button type="button" className={secondary} disabled={busy} onClick={check}>Check status</button>}
              <button type="button" className={secondary} disabled={busy} onClick={() => {
                if (pending.status === "PUBLISHED") {
                  changeFormat(format);
                  setCaption("");
                }
                setPending(undefined);
                setError("");
                setNotice("");
              }}>{pending.status === "PUBLISHED" ? "Create another" : "Edit draft"}</button>
            </>
          )}
        </div>
      </form>
      <p aria-live="polite" className="mt-3 text-sm text-muted">
        {busy ? "Working with Instagram…" : notice || (pending && (
          { IN_PROGRESS: "Instagram is processing the media. Check again in about a minute.", FINISHED: "Media is ready to publish.", PUBLISHED: "Published on Instagram.", ERROR: "Instagram could not process this media. Edit the draft and try again.", EXPIRED: "This upload expired. Prepare the draft again." }[pending.status] ?? pending.status
        ))}
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-error">{error}</p>}
    </section>
  );
}

function mediaFormat(item: InstagramMedia) {
  if (item.media_product_type === "STORY") return "Stories";
  if (item.media_product_type === "REELS") return "Reels";
  if (item.media_type === "CAROUSEL_ALBUM") return "Carousels";
  return "Feed posts";
}

function Library({ account, stories }: { account: Account; stories: boolean }) {
  const [items, setItems] = useState<InstagramMedia[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [page, setPage] = useState<string>();
  const [filter, setFilter] = useState("All");
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ instagramAccountId: account.id, limit: "24", collection: stories ? "stories" : "media" });
    if (page) params.set("cursor", page);
    fetch(`/api/instagram/posts?${params}`, { signal: controller.signal })
      .then((response) => response.json())
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!result.success) throw new Error(result.error);
        setItems((current) => page ? [...current, ...result.data.filter((item: InstagramMedia) => !current.some(({ id }) => id === item.id))] : result.data);
        setCursor(result.nextCursor);
      })
      .catch((error) => { if (!controller.signal.aborted) setError(message(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [account.id, page, refresh, stories]);

  const visible = items.filter((item) =>
    (stories || filter === "All" || mediaFormat(item) === filter)
    && (item.caption ?? "").toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        {!stories && (
          <>
            <input aria-label="Search loaded captions" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search loaded captions" className={`${field} min-w-40 flex-1`} />
            <select aria-label="Filter by format" value={filter} onChange={(event) => setFilter(event.target.value)} className={`${field} w-auto`}>
              {["All", "Feed posts", "Reels", "Carousels"].map((type) => <option key={type}>{type}</option>)}
            </select>
          </>
        )}
        <button type="button" className={secondary} disabled={loading} onClick={() => { setLoading(true); setError(""); setPage(undefined); setRefresh(refresh + 1); }}>Refresh</button>
      </div>
      {loading && <p role="status" className="mb-3 text-sm text-muted">Loading Instagram content…</p>}
      {error && <p role="alert" className="mb-3 text-sm text-error">{error}</p>}
      {!loading && !error && visible.length === 0 && <p className="rounded-xl border border-dashed border-border p-6 text-sm text-muted">{items.length ? "No matches in the loaded content." : stories ? "No active Stories." : "No published content yet."}</p>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-3">
        {visible.map((item) => {
          const type = stories ? "Story" : mediaFormat(item);
          const permalink = item.permalink && previewUrl(item.permalink);
          return (
            <li key={item.id} className="min-w-0 overflow-hidden rounded-xl border border-border bg-background">
              <div className="flex aspect-square items-center justify-center bg-surface-hover">
                <Preview url={item.thumbnail_url || item.media_url} video={!item.thumbnail_url && item.media_type === "VIDEO"} alt={type} />
              </div>
              <div className="space-y-1 p-3">
                <div className="flex flex-wrap justify-between gap-1 text-xs text-muted">
                  <span className="font-medium text-foreground">{type}</span>
                  {item.timestamp && <time dateTime={item.timestamp}>{new Date(item.timestamp).toLocaleDateString()}</time>}
                </div>
                {item.caption && <details className="text-sm"><summary className="cursor-pointer truncate">{item.caption}</summary><p className="mt-1 whitespace-pre-wrap break-words text-muted">{item.caption}</p></details>}
                {permalink && <a href={permalink} target="_blank" rel="noreferrer" className="inline-block text-xs font-semibold text-accent">Open on Instagram ↗</a>}
              </div>
            </li>
          );
        })}
      </ul>
      {cursor && <button type="button" className={`${secondary} mt-4`} disabled={loading} onClick={() => { setLoading(true); setError(""); if (page === cursor) setRefresh(refresh + 1); setPage(cursor); }}>Load more</button>}
    </>
  );
}

export function InstagramContent({ accounts, canPublish, userId }: { accounts: Account[]; canPublish: boolean; userId: string }) {
  const [accountId, setAccountId] = useState(accounts[0]?.id);
  const [stories, setStories] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const account = accounts.find(({ id }) => id === accountId);
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Instagram content</h1>
          <p className="mt-1 text-sm text-muted">Publish and browse content by account.</p>
        </div>
        {account && (
          <label className="space-y-1 text-xs font-semibold text-muted">
            <span>Instagram account</span>
            <select className={field} value={account.id} onChange={(event) => setAccountId(event.target.value)}>
              {accounts.map(({ id, username }) => <option key={id} value={id}>@{username}</option>)}
            </select>
          </label>
        )}
      </header>
      {account ? (
        <div className={`grid items-start gap-5 ${canPublish ? "xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]" : ""}`}>
          {canPublish && <Composer key={account.id} account={account} userId={userId} onPublished={(isStory) => { setStories(isStory); setRefresh(refresh + 1); }} />}
          <section className="min-w-0 rounded-2xl border border-border bg-surface p-5 sm:p-6">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Content library</h2>
              <div className="flex gap-1 rounded-xl border border-border p-1" aria-label="Content collection" role="group">
                <button type="button" aria-pressed={!stories} className={`rounded-lg px-3 py-1.5 text-sm ${!stories ? "bg-accent/10 text-accent" : "text-muted"}`} onClick={() => setStories(false)}>Feed &amp; Reels</button>
                <button type="button" aria-pressed={stories} className={`rounded-lg px-3 py-1.5 text-sm ${stories ? "bg-accent/10 text-accent" : "text-muted"}`} onClick={() => setStories(true)}>Active Stories</button>
              </div>
            </div>
            <Library key={`${account.id}:${stories}:${refresh}`} account={account} stories={stories} />
          </section>
        </div>
      ) : <div className="rounded-2xl border border-border bg-surface p-6"><p className="mb-4 text-sm text-muted">Connect a professional Instagram account to manage content.</p><Link href="/settings" className={primary}>Open Instagram settings</Link></div>}
    </div>
  );
}
