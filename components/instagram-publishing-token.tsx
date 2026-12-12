"use client";

import { useState } from "react";

const buttonClass = "rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface disabled:opacity-50";

export function InstagramPublishingToken({ accountId }: { accountId: string }) {
  // Undefined means hidden; null means the account has no token.
  const [token, setToken] = useState<string | null>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function manage(action?: "rotate" | "revoke") {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(
        `/api/instagram/publishing-token?accountId=${encodeURIComponent(accountId)}`,
        action ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        } : undefined,
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setToken(result.token);
      if (action === "revoke") setMessage("Token revoked.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not manage token.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Token copied.");
    } catch {
      setMessage("Copy failed. Select and copy the token manually.");
    }
  }

  return (
    <div className="mt-3 space-y-2">
      <p className="text-xs font-medium text-foreground">Bot publishing token</p>
      <div className="flex flex-wrap gap-2">
        {token === undefined ? (
          <button type="button" className={buttonClass} disabled={busy} onClick={() => manage()}>
            Manage token
          </button>
        ) : (
          <>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => manage("rotate")}>
              {token ? "Rotate token" : "Generate token"}
            </button>
            {token && (
              <>
                <button type="button" className={buttonClass} disabled={busy} onClick={() => copy(token)}>
                  Copy
                </button>
                <button type="button" className={buttonClass} disabled={busy} onClick={() => manage("revoke")}>
                  Revoke
                </button>
              </>
            )}
            <button type="button" className={buttonClass} disabled={busy} onClick={() => { setToken(undefined); setMessage(""); }}>
              Hide
            </button>
          </>
        )}
        <a className={buttonClass} href={`/api/instagram/connect?publishingAccountId=${encodeURIComponent(accountId)}`}>
          Authorize publishing on Instagram
        </a>
      </div>
      {token && (
        <>
          <input aria-label="Bot publishing token" className="w-full rounded-lg border border-border bg-surface px-2 py-1.5 font-mono text-xs text-foreground" readOnly value={token} />
          <p className="text-xs text-muted">Rotating or revoking stops bots using the old token.</p>
        </>
      )}
      <p aria-live="polite" className="text-xs text-muted">{message}</p>
    </div>
  );
}
