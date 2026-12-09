"use client";

/**
 * Manual Fallback DM Page
 *
 * Allows selecting a campaign ID to load previously unhandled, failed, or
 * skipped comments and trigger the campaign's DM flow or send a custom message.
 */

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import PostPicker from "@/components/post-picker";
import StatusBadge from "@/components/status-badge";

interface CampaignOption {
  id: string;
  name: string;
  goal: string | null;
  postId: string;
  postUrl: string | null;
  triggerType: "COMMENT" | "REEL_SHARE";
  allPosts: boolean;
  matchAllComments: boolean;
  dmEnabled: boolean;
  keywords: string[];
  dmMessage: string;
  isActive: boolean;
  wholeWordMatch: boolean;
  commentReplyEnabled: boolean;
  welcomeEnabled: boolean;
  followCheckEnabled: boolean;
  allowRepeatDMs: boolean;
  dmMessageType: "TEXT" | "CARD" | "CAROUSEL";
  instagramAccount: {
    id: string;
    username: string;
    instagramId: string;
  };
  trackedLinks: Array<{
    id: string;
    slug: string;
    destinationUrl: string;
    trackedUrl: string;
  }>;
}

interface FetchedComment {
  commentId: string;
  commentText: string;
  commenterId: string;
  commenterName: string | null;
  timestamp: string;
  keywordMatched: boolean;
  matchedKeyword: string | null;
  existingStatus: string | null;
  existingError: string | null;
  dmSentAt: string | null;
  handled: boolean;
  alreadySentToUser: boolean;
}

interface FailedOrSkippedLog {
  id: string;
  commentId: string;
  commenterId: string;
  commenterName: string | null;
  commentText: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
}

interface ManualEntry {
  commentId: string;
  commentText: string;
  commenterId: string;
  commenterName: string | null;
}

interface TriggerResultItem {
  commentId: string;
  commenterName: string | null;
  outcome: string;
  dmStatus: string | null;
  error: string | null;
}

interface TriggerSummary {
  total: number;
  sent: number;
  welcomeSent: number;
  repliedOnly: number;
  skipped: number;
  failed: number;
}

type CommentSourceTab = "post" | "logs" | "manual";
type CommentFilter = "unhandled" | "all" | "matched";
type TriggerMode = "campaign_flow" | "custom_message";

function describeCampaignFlow(campaign: CampaignOption): string {
  if (!campaign.dmEnabled) return "Public comment reply only";
  const steps: string[] = [];
  if (campaign.commentReplyEnabled) steps.push("Public reply");
  if (campaign.followCheckEnabled) steps.push("Follow gate card");
  else if (campaign.welcomeEnabled) steps.push("Welcome card");
  steps.push(`${campaign.dmMessageType} DM`);
  return steps.join(" -> ");
}

function FallbackPageContent() {
  const searchParams = useSearchParams();
  const initialCampaignId = searchParams.get("campaignId") ?? "";

  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [loadingCampaigns, setLoadingCampaigns] = useState(true);
  const [selectedCampaignId, setSelectedCampaignId] = useState(initialCampaignId);
  const [campaignIdInput, setCampaignIdInput] = useState(initialCampaignId);

  const [sourceTab, setSourceTab] = useState<CommentSourceTab>("post");
  const [mediaIdInput, setMediaIdInput] = useState("");
  const [showPostPicker, setShowPostPicker] = useState(false);

  const [loadingComments, setLoadingComments] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [comments, setComments] = useState<FetchedComment[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [failedOrSkippedLogs, setFailedOrSkippedLogs] = useState<FailedOrSkippedLog[]>([]);
  const [commentFilter, setCommentFilter] = useState<CommentFilter>("unhandled");

  // Manual comment ID fallback state
  const [manualCommentId, setManualCommentId] = useState("");
  const [manualCommenterName, setManualCommenterName] = useState("");
  const [manualCommentText, setManualCommentText] = useState("");
  const [manualEntries, setManualEntries] = useState<ManualEntry[]>([]);

  // Selection state keyed by commentId
  const [selectedCommentIds, setSelectedCommentIds] = useState<Record<string, boolean>>({});

  // Trigger options
  const [triggerMode, setTriggerMode] = useState<TriggerMode>("campaign_flow");
  const [customMessage, setCustomMessage] = useState("");
  const [respectUserDedup, setRespectUserDedup] = useState(true);
  const [onlyMatchedKeywords, setOnlyMatchedKeywords] = useState(false);

  const [triggering, setTriggering] = useState(false);
  const [triggerError, setTriggerError] = useState<string | null>(null);
  const [triggerResult, setTriggerResult] = useState<{
    automationName: string;
    mode: TriggerMode;
    summary: TriggerSummary;
    results: TriggerResultItem[];
  } | null>(null);

  const selectedCampaign = useMemo(
    () => campaigns.find((c) => c.id === selectedCampaignId) ?? null,
    [campaigns, selectedCampaignId]
  );

  const fetchCommentsForCampaign = useCallback(
    async (
      campaign: CampaignOption,
      mediaIdOverride?: string,
      cursor?: string
    ) => {
      const targetMediaId =
        mediaIdOverride !== undefined
          ? mediaIdOverride.trim()
          : !campaign.allPosts && campaign.postId !== "ALL"
            ? campaign.postId
            : "";

      if (cursor) {
        setLoadingMore(true);
      } else {
        setLoadingComments(true);
        setCommentsError(null);
      }

      try {
        const params = new URLSearchParams({ automationId: campaign.id });
        if (targetMediaId) params.set("mediaId", targetMediaId);
        if (cursor) params.set("cursor", cursor);

        const res = await fetch(`/api/fallback/comments?${params}`);
        const payload = await res.json();
        if (!payload.success) {
          setCommentsError(payload.error ?? "Failed to fetch comments");
          if (!cursor) {
            setComments([]);
            setNextCursor(null);
          }
          return;
        }

        const fetched: FetchedComment[] = payload.data.comments ?? [];
        setComments((prev) => (cursor ? [...prev, ...fetched] : fetched));
        setNextCursor(payload.data.nextCursor ?? null);
        setFailedOrSkippedLogs(payload.data.failedOrSkippedLogs ?? []);
      } catch {
        setCommentsError("Failed to fetch comments");
      } finally {
        setLoadingComments(false);
        setLoadingMore(false);
      }
    },
    []
  );

  const applyCampaignSelection = useCallback(
    (campaign: CampaignOption) => {
      setSelectedCampaignId(campaign.id);
      setCampaignIdInput(campaign.id);
      setSelectedCommentIds({});
      setTriggerResult(null);
      setTriggerError(null);
      setCommentsError(null);
      setRespectUserDedup(!campaign.allowRepeatDMs);

      const pinnedPostId =
        !campaign.allPosts && campaign.postId !== "ALL" ? campaign.postId : "";
      setMediaIdInput(pinnedPostId);
      setShowPostPicker(!pinnedPostId);

      void fetchCommentsForCampaign(campaign, pinnedPostId);
    },
    [fetchCommentsForCampaign]
  );

  useEffect(() => {
    let active = true;
    fetch("/api/automations")
      .then((res) => res.json())
      .then((payload) => {
        if (!active || !payload.success) return;
        const list: CampaignOption[] = payload.data ?? [];
        setCampaigns(list);

        if (list.length === 0) return;
        const matched =
          (initialCampaignId &&
            list.find((c) => c.id === initialCampaignId)) ||
          list[0];
        if (matched) {
          applyCampaignSelection(matched);
        }
      })
      .catch(() => {
        if (active) setCampaigns([]);
      })
      .finally(() => {
        if (active) setLoadingCampaigns(false);
      });

    return () => {
      active = false;
    };
  }, [initialCampaignId, applyCampaignSelection]);

  function handleSelectFromDropdown(id: string) {
    const campaign = campaigns.find((c) => c.id === id);
    if (campaign) {
      applyCampaignSelection(campaign);
    }
  }

  function handleApplyCampaignIdInput() {
    const trimmed = campaignIdInput.trim();
    if (!trimmed) return;
    const campaign = campaigns.find((c) => c.id === trimmed);
    if (campaign) {
      applyCampaignSelection(campaign);
    } else {
      setSelectedCampaignId("");
      setComments([]);
      setFailedOrSkippedLogs([]);
      setCommentsError(`No campaign found in this workspace with ID "${trimmed}".`);
    }
  }

  const visiblePostComments = useMemo(() => {
    if (commentFilter === "all") return comments;
    if (commentFilter === "matched") {
      return comments.filter((c) => !c.handled && c.keywordMatched);
    }
    return comments.filter((c) => !c.handled);
  }, [comments, commentFilter]);

  // Combined lookup for selected comment payloads across all sources
  const commentLookup = useMemo(() => {
    const map = new Map<
      string,
      {
        commentId: string;
        commentText: string;
        commenterId: string;
        commenterName: string | null;
      }
    >();

    for (const c of comments) {
      map.set(c.commentId, {
        commentId: c.commentId,
        commentText: c.commentText,
        commenterId: c.commenterId,
        commenterName: c.commenterName,
      });
    }
    for (const l of failedOrSkippedLogs) {
      if (!map.has(l.commentId)) {
        map.set(l.commentId, {
          commentId: l.commentId,
          commentText: l.commentText,
          commenterId: l.commenterId,
          commenterName: l.commenterName,
        });
      }
    }
    for (const m of manualEntries) {
      map.set(m.commentId, m);
    }
    return map;
  }, [comments, failedOrSkippedLogs, manualEntries]);

  const selectedCommentsPayload = useMemo(() => {
    return Object.entries(selectedCommentIds)
      .filter(([, checked]) => checked)
      .map(([id]) => commentLookup.get(id))
      .filter(
        (
          item
        ): item is {
          commentId: string;
          commentText: string;
          commenterId: string;
          commenterName: string | null;
        } => Boolean(item)
      );
  }, [selectedCommentIds, commentLookup]);

  function toggleComment(commentId: string) {
    setSelectedCommentIds((prev) => ({
      ...prev,
      [commentId]: !prev[commentId],
    }));
  }

  function selectAllVisibleUnhandled() {
    const next: Record<string, boolean> = { ...selectedCommentIds };
    if (sourceTab === "post") {
      for (const c of visiblePostComments) {
        if (!c.handled) next[c.commentId] = true;
      }
    } else if (sourceTab === "logs") {
      for (const log of failedOrSkippedLogs) {
        next[log.commentId] = true;
      }
    } else {
      for (const entry of manualEntries) {
        next[entry.commentId] = true;
      }
    }
    setSelectedCommentIds(next);
  }

  function clearSelection() {
    setSelectedCommentIds({});
  }

  function handleAddManualEntry(e: React.FormEvent) {
    e.preventDefault();
    const id = manualCommentId.trim();
    if (!id) return;

    const cleanUsername = manualCommenterName.trim().replace(/^@/, "") || null;
    const newEntry: ManualEntry = {
      commentId: id,
      commentText: manualCommentText.trim() || "[Manual fallback comment]",
      commenterId: "",
      commenterName: cleanUsername,
    };

    setManualEntries((prev) => {
      const exists = prev.some((item) => item.commentId === id);
      return exists
        ? prev.map((item) => (item.commentId === id ? newEntry : item))
        : [newEntry, ...prev];
    });
    setSelectedCommentIds((prev) => ({ ...prev, [id]: true }));
    setManualCommentId("");
    setManualCommenterName("");
    setManualCommentText("");
  }

  async function handleTrigger() {
    if (!selectedCampaign || selectedCommentsPayload.length === 0) return;
    if (triggerMode === "custom_message" && !customMessage.trim()) {
      setTriggerError("Please enter a custom message to send.");
      return;
    }

    setTriggering(true);
    setTriggerError(null);
    setTriggerResult(null);

    try {
      const res = await fetch("/api/fallback/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          automationId: selectedCampaign.id,
          mode: triggerMode,
          customMessage:
            triggerMode === "custom_message" ? customMessage.trim() : undefined,
          respectUserDedup,
          ignoreKeywordMatch:
            triggerMode === "custom_message" ? true : !onlyMatchedKeywords,
          comments: selectedCommentsPayload.slice(0, 50),
        }),
      });

      const payload = await res.json();
      if (!payload.success) {
        setTriggerError(payload.error ?? "Failed to trigger fallback DMs");
        return;
      }

      setTriggerResult(payload.data);
      setSelectedCommentIds({});
      // Refresh comments & logs so newly handled rows reflect updated status
      await fetchCommentsForCampaign(selectedCampaign, mediaIdInput);
    } catch {
      setTriggerError("Failed to trigger fallback DMs");
    } finally {
      setTriggering(false);
    }
  }

  if (loadingCampaigns) {
    return (
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="glass rounded-2xl p-6 h-40 animate-pulse" />
        <div className="glass rounded-2xl p-6 h-72 animate-pulse" />
      </div>
    );
  }

  if (campaigns.length === 0) {
    return (
      <div className="max-w-3xl mx-auto glass rounded-2xl p-12 text-center animate-fade-in">
        <h2 className="text-lg font-semibold text-foreground">No campaigns found</h2>
        <p className="mt-2 text-sm text-muted">
          Create a campaign first so you can select it as a fallback target for unhandled comments.
        </p>
        <Link
          href="/campaigns/new"
          className="mt-6 inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover transition-colors"
        >
          Create Campaign
        </Link>
      </div>
    );
  }

  const unhandledCount = comments.filter((c) => !c.handled).length;

  return (
    <div className="max-w-5xl mx-auto space-y-6 animate-fade-in">
      {/* Intro */}
      <div className="glass rounded-2xl p-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              Manual Fallback for Unhandled Comments
            </h2>
            <p className="mt-1 text-sm text-muted">
              Select a campaign ID, load comments that were missed or failed previously, and trigger the campaign&apos;s DM flow or send a custom private reply.
            </p>
          </div>
          <Link
            href="/logs"
            className="shrink-0 text-xs font-medium text-accent hover:underline"
          >
            View DM Logs
          </Link>
        </div>
      </div>

      {/* Step 1: Select Campaign / Campaign ID */}
      <section className="glass rounded-2xl p-6 space-y-5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground uppercase tracking-wider">
            1. Select Campaign
          </h3>
          {selectedCampaign && (
            <span className="rounded-full border border-border bg-surface px-2.5 py-1 font-mono text-xs text-muted">
              ID: {selectedCampaign.id}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <label className="flex flex-col gap-2 text-sm">
            <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Choose Campaign
            </span>
            <select
              value={selectedCampaignId}
              onChange={(e) => handleSelectFromDropdown(e.target.value)}
              className="rounded-xl border border-border bg-surface px-3 py-2.5 text-sm text-foreground outline-none transition-colors focus:border-accent/40"
            >
              {!selectedCampaign && (
                <option value="">Select a campaign...</option>
              )}
              {campaigns.map((campaign) => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.name} (@{campaign.instagramAccount.username}) — {campaign.id}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-2 text-sm">
            <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Or Enter Campaign ID
            </span>
            <div className="flex gap-2">
              <input
                type="text"
                value={campaignIdInput}
                onChange={(e) => setCampaignIdInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleApplyCampaignIdInput();
                  }
                }}
                placeholder="Paste campaign ID (e.g. cm9...)"
                className="flex-1 rounded-xl border border-border bg-surface px-3 py-2.5 font-mono text-xs text-foreground placeholder:text-zinc-500 outline-none transition-colors focus:border-accent/40"
              />
              <button
                type="button"
                onClick={handleApplyCampaignIdInput}
                className="rounded-xl border border-border bg-surface px-4 py-2 text-xs font-semibold text-foreground hover:border-border-hover hover:bg-surface-hover transition-colors"
              >
                Select ID
              </button>
            </div>
          </div>
        </div>

        {selectedCampaign && (
          <div className="rounded-xl border border-border bg-surface/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-sm font-semibold text-foreground">
                {selectedCampaign.name}
              </span>
              <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted">
                @{selectedCampaign.instagramAccount.username}
              </span>
              <span
                className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                  selectedCampaign.isActive
                    ? "bg-success/10 text-success"
                    : "bg-zinc-500/10 text-zinc-400"
                }`}
              >
                {selectedCampaign.isActive ? "Active" : "Paused"}
              </span>
              <span className="rounded-md border border-border bg-surface px-2 py-0.5 text-xs text-muted">
                {selectedCampaign.allPosts
                  ? "All posts"
                  : `Post ID: ${selectedCampaign.postId}`}
              </span>
              <span className="rounded-md border border-accent/20 bg-accent/10 px-2 py-0.5 text-xs text-accent">
                {describeCampaignFlow(selectedCampaign)}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="font-medium text-zinc-400">Keywords:</span>
              {selectedCampaign.matchAllComments ? (
                <span>Any comment</span>
              ) : selectedCampaign.keywords.length > 0 ? (
                selectedCampaign.keywords.map((kw) => (
                  <span
                    key={kw}
                    className="rounded-md bg-accent/10 px-2 py-0.5 text-accent border border-accent/15"
                  >
                    {kw}
                  </span>
                ))
              ) : (
                <span>None</span>
              )}
            </div>

            {selectedCampaign.dmMessage && (
              <p className="text-xs text-muted truncate">
                <span className="font-medium text-zinc-400">Campaign DM:</span>{" "}
                &ldquo;{selectedCampaign.dmMessage}&rdquo;
              </p>
            )}

            {!selectedCampaign.isActive &&
              (selectedCampaign.welcomeEnabled ||
                selectedCampaign.followCheckEnabled) && (
                <p className="text-xs text-warning">
                  Note: This campaign is paused. Interactive Welcome / Follow Gate button callbacks require the campaign to be Active, or you can use Custom Message mode below.
                </p>
              )}
          </div>
        )}
      </section>

      {/* Step 2: Load Unhandled Comments */}
      {selectedCampaign && (
        <section className="glass rounded-2xl p-6 space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h3 className="text-sm font-semibold text-foreground uppercase tracking-wider">
              2. Select Unhandled Comments
            </h3>

            {/* Source Tabs */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSourceTab("post")}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  sourceTab === "post"
                    ? "bg-accent/15 text-accent border border-accent/25"
                    : "bg-surface text-muted border border-border hover:text-foreground"
                }`}
              >
                Instagram Post Comments ({unhandledCount} unhandled)
              </button>
              <button
                type="button"
                onClick={() => setSourceTab("logs")}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  sourceTab === "logs"
                    ? "bg-accent/15 text-accent border border-accent/25"
                    : "bg-surface text-muted border border-border hover:text-foreground"
                }`}
              >
                Failed / Skipped Logs ({failedOrSkippedLogs.length})
              </button>
              <button
                type="button"
                onClick={() => setSourceTab("manual")}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  sourceTab === "manual"
                    ? "bg-accent/15 text-accent border border-accent/25"
                    : "bg-surface text-muted border border-border hover:text-foreground"
                }`}
              >
                Manual Comment ID ({manualEntries.length})
              </button>
            </div>
          </div>

          {sourceTab === "post" && (
            <div className="space-y-4">
              {/* Post / Media ID controls */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <label className="flex-1 flex flex-col gap-2 text-sm">
                  <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    Instagram Post / Media ID
                  </span>
                  <input
                    type="text"
                    value={mediaIdInput}
                    onChange={(e) => setMediaIdInput(e.target.value)}
                    placeholder="Pick a post below or paste Instagram media ID"
                    className="rounded-xl border border-border bg-surface px-3 py-2.5 font-mono text-xs text-foreground placeholder:text-zinc-500 outline-none focus:border-accent/40"
                  />
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowPostPicker((v) => !v)}
                    className="rounded-xl border border-border bg-surface px-4 py-2.5 text-xs font-semibold text-muted hover:text-foreground hover:border-border-hover transition-colors"
                  >
                    {showPostPicker ? "Hide Posts" : "Pick Post"}
                  </button>
                  <button
                    type="button"
                    disabled={loadingComments || !mediaIdInput.trim()}
                    onClick={() =>
                      void fetchCommentsForCampaign(selectedCampaign, mediaIdInput)
                    }
                    className="rounded-xl bg-accent/15 border border-accent/25 px-4 py-2.5 text-xs font-semibold text-accent hover:bg-accent/25 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                  >
                    {loadingComments ? "Fetching..." : "Fetch Comments"}
                  </button>
                </div>
              </div>

              {showPostPicker && (
                <div className="rounded-xl border border-border bg-surface/50 p-4 space-y-2">
                  <p className="text-xs font-medium text-muted">
                    Select a post from @{selectedCampaign.instagramAccount.username}
                  </p>
                  <PostPicker
                    selectedPostId={mediaIdInput || null}
                    instagramAccountId={selectedCampaign.instagramAccount.id}
                    onSelect={(postId) => {
                      setMediaIdInput(postId);
                      setShowPostPicker(false);
                      void fetchCommentsForCampaign(selectedCampaign, postId);
                    }}
                  />
                </div>
              )}

              {commentsError && (
                <div className="rounded-xl border border-error/25 bg-error/10 p-3 text-xs text-error">
                  {commentsError}
                </div>
              )}

              {/* Filter & bulk selection controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { key: "unhandled", label: "Unhandled & Failed" },
                      { key: "matched", label: "Matching Keywords" },
                      { key: "all", label: "All Comments" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setCommentFilter(item.key)}
                      className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                        commentFilter === item.key
                          ? "bg-surface-hover text-foreground border border-border-hover"
                          : "text-muted hover:text-foreground border border-transparent"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={selectAllVisibleUnhandled}
                    className="text-xs font-medium text-accent hover:underline"
                  >
                    Select all unhandled
                  </button>
                  <span className="text-zinc-600">·</span>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="text-xs font-medium text-muted hover:text-foreground"
                  >
                    Clear ({selectedCommentsPayload.length})
                  </button>
                </div>
              </div>

              {/* Comments list */}
              {loadingComments ? (
                <div className="space-y-2">
                  {[...Array(4)].map((_, i) => (
                    <div key={i} className="h-14 rounded-xl bg-zinc-800/70 animate-pulse" />
                  ))}
                </div>
              ) : visiblePostComments.length === 0 ? (
                <div className="rounded-xl border border-border bg-surface/40 p-8 text-center text-sm text-muted">
                  {!mediaIdInput.trim()
                    ? "Pick an Instagram post or enter a Media ID above to fetch comments."
                    : comments.length === 0
                      ? "No external comments found on this post."
                      : "No comments match this filter."}
                </div>
              ) : (
                <div className="divide-y divide-border rounded-xl border border-border bg-surface/40 max-h-96 overflow-y-auto">
                  {visiblePostComments.map((comment) => {
                    const checked = Boolean(selectedCommentIds[comment.commentId]);
                    return (
                      <label
                        key={comment.commentId}
                        className={`flex items-start gap-3 p-4 transition-colors ${
                          comment.handled
                            ? "opacity-60 cursor-not-allowed"
                            : "cursor-pointer hover:bg-surface-hover/50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={comment.handled}
                          checked={checked}
                          onChange={() => toggleComment(comment.commentId)}
                          className="mt-1 h-4 w-4 rounded border-border bg-surface accent-indigo-500"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-foreground">
                              @{comment.commenterName ?? (comment.commenterId.slice(0, 8) || "unknown")}
                            </span>
                            <span className="font-mono text-[11px] text-zinc-500">
                              {comment.commentId}
                            </span>
                            {comment.keywordMatched ? (
                              <span className="rounded-md bg-success/10 px-2 py-0.5 text-[11px] font-medium text-success">
                                {comment.matchedKeyword
                                  ? `Matched: ${comment.matchedKeyword}`
                                  : "Matches rule"}
                              </span>
                            ) : (
                              <span className="rounded-md bg-zinc-500/10 px-2 py-0.5 text-[11px] text-zinc-400">
                                No keyword match
                              </span>
                            )}
                            {comment.alreadySentToUser && !comment.handled && (
                              <span className="rounded-md bg-warning/10 px-2 py-0.5 text-[11px] text-warning">
                                User already DM&apos;d
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-muted break-words">
                            {comment.commentText}
                          </p>
                          {comment.existingError && (
                            <p className="text-xs text-error">
                              Previous error: {comment.existingError}
                            </p>
                          )}
                        </div>
                        <div className="shrink-0 flex flex-col items-end gap-1">
                          {comment.existingStatus ? (
                            <StatusBadge status={comment.existingStatus} />
                          ) : (
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/10 px-2.5 py-1 text-xs font-medium text-accent">
                              <span className="w-1.5 h-1.5 rounded-full bg-accent" />
                              Unhandled
                            </span>
                          )}
                          <span className="text-[11px] text-zinc-500">
                            {new Date(comment.timestamp).toLocaleDateString()}
                          </span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              {nextCursor && (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() =>
                    void fetchCommentsForCampaign(
                      selectedCampaign,
                      mediaIdInput,
                      nextCursor
                    )
                  }
                  className="w-full rounded-xl border border-border py-2 text-xs font-medium text-muted hover:text-foreground hover:border-border-hover transition-colors disabled:opacity-50"
                >
                  {loadingMore ? "Loading more..." : "Load more comments"}
                </button>
              )}
            </div>
          )}

          {sourceTab === "logs" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs text-muted">
                  Comments previously recorded as Failed, Pending, or Skipped for this campaign.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={selectAllVisibleUnhandled}
                    className="text-xs font-medium text-accent hover:underline"
                  >
                    Select all
                  </button>
                  <span className="text-zinc-600">·</span>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="text-xs font-medium text-muted hover:text-foreground"
                  >
                    Clear ({selectedCommentsPayload.length})
                  </button>
                </div>
              </div>

              {failedOrSkippedLogs.length === 0 ? (
                <div className="rounded-xl border border-border bg-surface/40 p-8 text-center text-sm text-muted">
                  No failed or skipped DM logs found for this campaign.
                </div>
              ) : (
                <div className="divide-y divide-border rounded-xl border border-border bg-surface/40 max-h-96 overflow-y-auto">
                  {failedOrSkippedLogs.map((log) => (
                    <label
                      key={log.id}
                      className="flex items-start gap-3 p-4 cursor-pointer hover:bg-surface-hover/50 transition-colors"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(selectedCommentIds[log.commentId])}
                        onChange={() => toggleComment(log.commentId)}
                        className="mt-1 h-4 w-4 rounded border-border bg-surface accent-indigo-500"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            @{log.commenterName ?? log.commenterId.slice(0, 8)}
                          </span>
                          <span className="font-mono text-[11px] text-zinc-500">
                            {log.commentId}
                          </span>
                        </div>
                        <p className="text-sm text-muted break-words">
                          {log.commentText}
                        </p>
                        {log.errorMessage && (
                          <p className="text-xs text-error">{log.errorMessage}</p>
                        )}
                      </div>
                      <div className="shrink-0 flex flex-col items-end gap-1">
                        <StatusBadge status={log.status} />
                        <span className="text-[11px] text-zinc-500">
                          {new Date(log.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          {sourceTab === "manual" && (
            <div className="space-y-4">
              <form
                onSubmit={handleAddManualEntry}
                className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
              >
                <label className="flex flex-col gap-1.5 text-xs">
                  <span className="font-semibold uppercase tracking-wide text-zinc-500">
                    Comment ID *
                  </span>
                  <input
                    type="text"
                    required
                    value={manualCommentId}
                    onChange={(e) => setManualCommentId(e.target.value)}
                    placeholder="179..."
                    className="rounded-xl border border-border bg-surface px-3 py-2.5 font-mono text-xs text-foreground placeholder:text-zinc-500 outline-none focus:border-accent/40"
                  />
                </label>
                <label className="flex flex-col gap-1.5 text-xs">
                  <span className="font-semibold uppercase tracking-wide text-zinc-500">
                    @username (optional)
                  </span>
                  <input
                    type="text"
                    value={manualCommenterName}
                    onChange={(e) => setManualCommenterName(e.target.value)}
                    placeholder="johndoe"
                    className="rounded-xl border border-border bg-surface px-3 py-2.5 text-xs text-foreground placeholder:text-zinc-500 outline-none focus:border-accent/40"
                  />
                </label>
                <label className="flex flex-col gap-1.5 text-xs">
                  <span className="font-semibold uppercase tracking-wide text-zinc-500">
                    Comment text (optional)
                  </span>
                  <input
                    type="text"
                    value={manualCommentText}
                    onChange={(e) => setManualCommentText(e.target.value)}
                    placeholder="LINK please"
                    className="rounded-xl border border-border bg-surface px-3 py-2.5 text-xs text-foreground placeholder:text-zinc-500 outline-none focus:border-accent/40"
                  />
                </label>
                <button
                  type="submit"
                  className="rounded-xl border border-accent/25 bg-accent/15 px-4 py-2.5 text-xs font-semibold text-accent hover:bg-accent/25 transition-colors"
                >
                  Add Comment
                </button>
              </form>

              {manualEntries.length > 0 && (
                <div className="divide-y divide-border rounded-xl border border-border bg-surface/40">
                  {manualEntries.map((entry) => (
                    <label
                      key={entry.commentId}
                      className="flex items-center gap-3 p-3.5 cursor-pointer hover:bg-surface-hover/50"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(selectedCommentIds[entry.commentId])}
                        onChange={() => toggleComment(entry.commentId)}
                        className="h-4 w-4 rounded border-border bg-surface accent-indigo-500"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-foreground">
                          @{entry.commenterName ?? "manual"}{" "}
                          <span className="ml-2 font-mono text-xs text-zinc-500">
                            {entry.commentId}
                          </span>
                        </p>
                        <p className="text-xs text-muted truncate">
                          {entry.commentText}
                        </p>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Step 3: Trigger DM Flow or Custom Message */}
      {selectedCampaign && (
        <section className="glass rounded-2xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground uppercase tracking-wider">
              3. Choose DM Action &amp; Trigger
            </h3>
            <span className="text-xs text-muted">
              {selectedCommentsPayload.length} comment{selectedCommentsPayload.length === 1 ? "" : "s"} selected
            </span>
          </div>

          {/* Mode Toggle */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setTriggerMode("campaign_flow")}
              className={`rounded-xl border p-4 text-left transition-all ${
                triggerMode === "campaign_flow"
                  ? "border-accent bg-accent/10"
                  : "border-border bg-surface/50 hover:border-border-hover"
              }`}
            >
              <p className="text-sm font-semibold text-foreground">
                Trigger Campaign DM Flow
              </p>
              <p className="mt-1 text-xs text-muted">
                Runs {describeCampaignFlow(selectedCampaign)} with tracked links and campaign settings.
              </p>
            </button>

            <button
              type="button"
              onClick={() => setTriggerMode("custom_message")}
              className={`rounded-xl border p-4 text-left transition-all ${
                triggerMode === "custom_message"
                  ? "border-accent bg-accent/10"
                  : "border-border bg-surface/50 hover:border-border-hover"
              }`}
            >
              <p className="text-sm font-semibold text-foreground">
                Send Custom Message
              </p>
              <p className="mt-1 text-xs text-muted">
                Write a custom private reply DM to send directly to the selected commenters.
              </p>
            </button>
          </div>

          {triggerMode === "campaign_flow" ? (
            <div className="rounded-xl border border-border bg-surface/50 p-4 space-y-3">
              <label className="flex items-center gap-2.5 text-xs text-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyMatchedKeywords}
                  onChange={(e) => setOnlyMatchedKeywords(e.target.checked)}
                  className="h-4 w-4 rounded border-border bg-surface accent-indigo-500"
                />
                <span>
                  Only send to comments matching campaign keywords (unchecked sends to all selected comments)
                </span>
              </label>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                  Custom DM Message
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCustomMessage((m) => `${m}{username}`)}
                    className="rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-muted hover:text-foreground"
                  >
                    + {"{username}"}
                  </button>
                  {selectedCampaign.trackedLinks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCustomMessage((m) => `${m}{link}`)}
                      className="rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-muted hover:text-foreground"
                    >
                      + {"{link}"}
                    </button>
                  )}
                  <span className="text-[11px] text-zinc-500">
                    {customMessage.length}/1000
                  </span>
                </div>
              </div>
              <textarea
                rows={4}
                maxLength={1000}
                value={customMessage}
                onChange={(e) => setCustomMessage(e.target.value)}
                placeholder="Hey {username}! Sorry we missed your comment earlier — here is your link..."
                className="w-full rounded-xl border border-border bg-surface px-4 py-3 text-sm text-foreground placeholder:text-zinc-500 outline-none focus:border-accent/40"
              />
            </div>
          )}

          <label className="flex items-center gap-2.5 text-xs text-muted cursor-pointer">
            <input
              type="checkbox"
              checked={respectUserDedup}
              onChange={(e) => setRespectUserDedup(e.target.checked)}
              className="h-4 w-4 rounded border-border bg-surface accent-indigo-500"
            />
            <span>
              Skip commenters who already received a DM from this campaign
            </span>
          </label>

          {triggerError && (
            <div className="rounded-xl border border-error/25 bg-error/10 p-3 text-xs text-error">
              {triggerError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <p className="text-xs text-zinc-500">
              Max 50 comments per batch. Meta allows one private reply per comment within 7 days.
            </p>
            <button
              type="button"
              disabled={
                triggering ||
                selectedCommentsPayload.length === 0 ||
                (triggerMode === "custom_message" && !customMessage.trim())
              }
              onClick={() => void handleTrigger()}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/20 hover:shadow-xl hover:shadow-indigo-500/30 transition-all disabled:opacity-40 disabled:pointer-events-none"
            >
              {triggering
                ? "Sending DMs..."
                : triggerMode === "custom_message"
                  ? `Send Custom Message (${selectedCommentsPayload.length})`
                  : `Trigger DM Flow (${selectedCommentsPayload.length})`}
            </button>
          </div>
        </section>
      )}

      {/* Results */}
      {triggerResult && (
        <section className="glass rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Fallback Execution Summary — {triggerResult.automationName}
              </h3>
              <p className="text-xs text-muted mt-0.5">
                {triggerResult.summary.sent} sent ·{" "}
                {triggerResult.summary.welcomeSent} awaiting click ·{" "}
                {triggerResult.summary.repliedOnly} replied ·{" "}
                {triggerResult.summary.skipped} skipped ·{" "}
                {triggerResult.summary.failed} failed
              </p>
            </div>
            <Link
              href="/logs"
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted hover:text-foreground hover:border-border-hover transition-colors"
            >
              Open DM Logs
            </Link>
          </div>

          <div className="divide-y divide-border rounded-xl border border-border bg-surface/40">
            {triggerResult.results.map((item) => (
              <div
                key={item.commentId}
                className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between p-3.5 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-foreground">
                    @{item.commenterName ?? "unknown"}
                  </span>{" "}
                  <span className="font-mono text-zinc-500">
                    ({item.commentId})
                  </span>
                  {item.error && (
                    <p className="mt-1 text-error">{item.error}</p>
                  )}
                </div>
                <div className="shrink-0">
                  {item.dmStatus ? (
                    <StatusBadge status={item.dmStatus} />
                  ) : (
                    <span className="rounded-full bg-zinc-500/10 px-2.5 py-1 text-zinc-400">
                      {item.outcome}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default function FallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-5xl mx-auto space-y-6">
          <div className="glass rounded-2xl p-6 h-40 animate-pulse" />
        </div>
      }
    >
      <FallbackPageContent />
    </Suspense>
  );
}
