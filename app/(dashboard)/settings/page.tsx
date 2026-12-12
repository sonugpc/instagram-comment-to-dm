"use client";

import { useEffect, useState } from "react";
import type { AccountOption } from "@/components/account-select";
import { InstagramPublishingToken } from "@/components/instagram-publishing-token";

const CONNECT_MESSAGES: Record<string, string> = {
  denied: "Instagram authorization was cancelled.",
  invalid: "The connection link expired or was invalid. Please try again.",
  forbidden: "Only workspace owners and admins can connect accounts.",
  already_connected: "That Instagram account is already connected to another workspace.",
  wrong_account: "Choose the same Instagram account when authorizing publishing.",
  account_limit: "Your plan's Instagram account limit is reached. Upgrade to connect more.",
  failed: "Could not connect Instagram. Please try again.",
};

type AccountHealth = { label: string; tone: "ok" | "warn" | "bad"; needsReconnect: boolean };

function getAccountHealth(account: {
  tokenExpiresAt: string | null;
  webhookSubscribed: boolean;
}): AccountHealth {
  if (account.tokenExpiresAt) {
    const msLeft = new Date(account.tokenExpiresAt).getTime() - Date.now();
    if (msLeft <= 0) return { label: "Token expired — reconnect", tone: "bad", needsReconnect: true };
    if (msLeft < 7 * 24 * 60 * 60 * 1000)
      return { label: "Token expires soon", tone: "warn", needsReconnect: true };
  }
  if (!account.webhookSubscribed)
    return { label: "Webhook pending — reconnect", tone: "warn", needsReconnect: true };
  return { label: "Healthy", tone: "ok", needsReconnect: false };
}

const DEV_MODE = process.env.NEXT_PUBLIC_DEV_MODE === "true";

interface SettingsData {
  workspace: {
    name: string;
    plan: string;
    subscriptionStatus: string;
    dmsSentThisPeriod: number;
  };
  instagramAccount: {
    id: string;
    username: string;
    instagramId: string;
    tokenExpiresAt: string | null;
    webhookSubscribed: boolean;
  } | null;
  instagramAccounts: Array<
    AccountOption & {
      tokenExpiresAt: string | null;
      webhookSubscribed: boolean;
    }
  >;
  plan: string;
  planLimits: {
    maxAutomations: number | null;
    maxDMsPerMonth: number;
    maxInstagramAccounts: number;
    maxWorkspaceMembers: number;
  };
}

interface WorkspaceMembersData {
  currentUserRole: "OWNER" | "ADMIN" | "MEMBER";
  members: Array<{
    id: string;
    role: "OWNER" | "ADMIN" | "MEMBER";
    createdAt: string;
    user: {
      id: string;
      email: string | null;
      name: string | null;
    };
  }>;
  invitations: Array<{
    id: string;
    email: string;
    role: "OWNER" | "ADMIN" | "MEMBER";
    inviteUrl: string;
    expiresAt: string;
  }>;
}

export default function SettingsPage() {
  const [data, setData] = useState<SettingsData | null>(null);
  const [membersData, setMembersData] = useState<WorkspaceMembersData | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"ADMIN" | "MEMBER">("MEMBER");
  const [memberError, setMemberError] = useState<string | null>(null);
  const [devToken, setDevToken] = useState("");
  const [devTokenError, setDevTokenError] = useState<string | null>(null);
  const [devTokenSuccess, setDevTokenSuccess] = useState<string | null>(null);
  const [showDevForm, setShowDevForm] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      fetch("/api/dashboard/stats").then((res) => res.json()),
      fetch("/api/workspace/members").then((res) => res.json()),
    ])
      .then(([statsPayload, membersPayload]) => {
        const reason = new URLSearchParams(window.location.search).get("instagram");
        if (reason && CONNECT_MESSAGES[reason]) setFlash(CONNECT_MESSAGES[reason]);
        if (statsPayload.success) setData(statsPayload.data);
        if (membersPayload.success) setMembersData(membersPayload.data);
      })
      .finally(() => setLoading(false));
  }, []);

  async function refreshMembers() {
    const res = await fetch("/api/workspace/members");
    const payload = await res.json();
    if (payload.success) setMembersData(payload.data);
  }

  async function disconnectInstagram(instagramAccountId: string) {
    if (!confirm("Disconnect Instagram? Campaigns for this account will stop sending DMs.")) {
      return;
    }

    setBusy(`disconnect:${instagramAccountId}`);
    await fetch("/api/instagram/disconnect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instagramAccountId }),
    });
    window.location.reload();
  }

  async function inviteMember(event: React.FormEvent) {
    event.preventDefault();
    setMemberError(null);
    setBusy("invite");
    const res = await fetch("/api/workspace/members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
    });
    const payload = await res.json();
    if (payload.success) {
      setMembersData(payload.data);
      setInviteEmail("");
    } else {
      setMemberError(payload.error ?? "Could not invite member");
    }
    setBusy(null);
  }

  async function removeInvitation(invitationId: string) {
    setBusy(`invite:${invitationId}`);
    await fetch("/api/workspace/members", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invitationId }),
    });
    await refreshMembers();
    setBusy(null);
  }

  async function connectWithToken(event: React.FormEvent) {
    event.preventDefault();
    setDevTokenError(null);
    setDevTokenSuccess(null);
    setBusy("dev-token");
    const res = await fetch("/api/instagram/connect-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: devToken }),
    });
    const payload = await res.json() as { success?: boolean; username?: string; error?: string };
    if (payload.success) {
      setDevTokenSuccess(`Connected @${payload.username}`);
      setDevToken("");
      setShowDevForm(false);
      window.location.reload();
    } else {
      setDevTokenError(payload.error ?? "Failed to connect");
    }
    setBusy(null);
  }

  async function startCheckout(plan: "PRO" | "AGENCY") {
    setBusy(plan);
    const res = await fetch("/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan }),
    });
    const payload = await res.json();
    if (payload.url) window.location.assign(payload.url);
    setBusy(null);
  }

  async function openBillingPortal() {
    setBusy("portal");
    const res = await fetch("/api/billing/portal", { method: "POST" });
    const payload = await res.json();
    if (payload.url) window.location.assign(payload.url);
    setBusy(null);
  }

  if (loading) {
    return <div className="glass rounded-2xl p-8 animate-pulse h-64" />;
  }

  const accounts = data?.instagramAccounts ?? [];
  const accountLimit = data?.planLimits.maxInstagramAccounts ?? 1;
  const canManageMembers =
    membersData?.currentUserRole === "OWNER" ||
    membersData?.currentUserRole === "ADMIN";
  const memberLimit =
    data?.planLimits.maxWorkspaceMembers ?? membersData?.members.length ?? 1;
  const pendingInviteCount = membersData?.invitations.length ?? 0;
  const memberLimitReached =
    (membersData?.members.length ?? 0) + pendingInviteCount >= memberLimit;
  const accountLimitReached = accounts.length >= accountLimit;
  const usage = data
    ? `${data.workspace.dmsSentThisPeriod} / ${data.planLimits.maxDMsPerMonth}`
    : "0 / 0";

  return (
    <div className="max-w-2xl mx-auto space-y-8 animate-fade-in">
      <section className="glass rounded-2xl p-6">
        <h2 className="text-base font-semibold mb-6">Instagram Connection</h2>
        {flash && (
          <div className="mb-4 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning">
            {flash}
          </div>
        )}

        <div className="space-y-4">
          <div className="flex items-center justify-between py-3 border-b border-border">
            <div>
              <p className="text-sm font-medium text-foreground">Status</p>
              <p className="text-xs text-muted mt-0.5">
                Comment webhooks and private replies depend on this connection.
              </p>
            </div>
            <span
              className={`px-3 py-1.5 rounded-full text-xs font-medium ${
                accounts.length > 0
                  ? "bg-success/10 text-success"
                  : "bg-warning/10 text-warning"
              }`}
            >
              {accounts.length > 0 ? "Connected" : "Not connected"}
            </span>
          </div>

          <div className="flex items-center justify-between py-3 border-b border-border">
            <div>
              <p className="text-sm font-medium text-foreground">Accounts</p>
              <p className="text-xs text-muted mt-0.5">
                {accounts.length} / {accountLimit} connected Instagram profiles
              </p>
            </div>
            <span className="text-sm text-muted">
              {accounts.length > 0 ? `${accounts.length} connected` : "None"}
            </span>
          </div>

          <div className="space-y-3 py-3">
            {accounts.length === 0 && (
              <p className="text-sm text-muted">
                Connect an Instagram professional account to launch campaigns.
              </p>
            )}
            {accounts.map((account) => {
              const health = getAccountHealth(account);
              const toneClass =
                health.tone === "ok"
                  ? "bg-success/10 text-success"
                  : health.tone === "warn"
                    ? "bg-warning/10 text-warning"
                    : "bg-error/10 text-error";
              return (
                <div
                  key={account.id}
                  className="flex flex-col gap-3 rounded-xl border border-border bg-surface/70 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-foreground">
                        @{account.username}
                      </p>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${toneClass}`}>
                        {health.label}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      Token expires{" "}
                      {account.tokenExpiresAt
                        ? new Date(account.tokenExpiresAt).toLocaleDateString()
                        : "not available"}
                    </p>
                    {canManageMembers && <InstagramPublishingToken accountId={account.id} />}
                  </div>
                  <div className="flex gap-2">
                    {health.needsReconnect && (
                      <a
                        href="/api/instagram/connect"
                        className="inline-flex items-center justify-center rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
                      >
                        Reconnect
                      </a>
                    )}
                    <button
                      onClick={() => disconnectInstagram(account.id)}
                      disabled={busy === `disconnect:${account.id}`}
                      className="inline-flex items-center justify-center rounded-xl border border-error/20 px-4 py-2 text-sm font-medium text-error transition-all hover:border-error/40 hover:bg-error/10 disabled:opacity-50"
                    >
                      {busy === `disconnect:${account.id}`
                        ? "Disconnecting..."
                        : "Disconnect"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="mt-6 pt-4 border-t border-border flex gap-3 flex-wrap">
          <a
            href="/api/instagram/connect"
            className="px-4 py-2 rounded-xl text-sm font-medium transition-colors bg-accent text-white hover:bg-accent-hover"
          >
            {accounts.length > 0 ? "Connect another account" : "Connect Instagram"}
          </a>
          {accountLimitReached && (
            <p className="self-center text-xs text-muted">
              Reconnect an existing account or upgrade to Agency for up to 10.
            </p>
          )}
          {DEV_MODE && (
            <button
              type="button"
              onClick={() => { setShowDevForm((v) => !v); setDevTokenError(null); setDevTokenSuccess(null); }}
              className="px-4 py-2 rounded-xl text-sm font-medium border border-dashed border-warning/50 text-warning hover:bg-warning/10 transition-colors"
            >
              Dev: paste token
            </button>
          )}
        </div>

        {DEV_MODE && showDevForm && (
          <div className="mt-4 rounded-xl border border-dashed border-warning/40 bg-warning/5 p-4">
            <p className="text-xs font-semibold text-warning mb-3">Dev Mode — paste an Instagram access token (starts with IG)</p>
            <form onSubmit={connectWithToken} className="flex flex-col gap-3 sm:flex-row">
              <input
                type="text"
                value={devToken}
                onChange={(e) => setDevToken(e.target.value)}
                placeholder="IGQVJx..."
                className="flex-1 rounded-xl border border-border bg-surface px-4 py-2 text-sm text-foreground font-mono outline-none transition-colors focus:border-warning/40"
                required
              />
              <button
                type="submit"
                disabled={busy === "dev-token"}
                className="rounded-xl bg-warning/20 border border-warning/40 px-4 py-2 text-sm font-semibold text-warning hover:bg-warning/30 transition-colors disabled:opacity-50"
              >
                {busy === "dev-token" ? "Connecting..." : "Connect"}
              </button>
            </form>
            {devTokenError && <p className="mt-2 text-xs text-error">{devTokenError}</p>}
            {devTokenSuccess && <p className="mt-2 text-xs text-success">{devTokenSuccess}</p>}
          </div>
        )}
      </section>

      <section className="glass rounded-2xl p-6">
        <h2 className="text-base font-semibold mb-6">Team</h2>
        <div className="space-y-3">
          {membersData?.members.map((member) => (
            <div
              key={member.id}
              className="flex items-center justify-between gap-4 border-b border-border py-3 last:border-0"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {member.user.name ?? member.user.email ?? "Unknown member"}
                </p>
                <p className="text-xs text-muted">{member.user.email}</p>
              </div>
              <span className="rounded-full border border-border px-3 py-1 text-xs font-semibold text-muted">
                {member.role}
              </span>
            </div>
          ))}
        </div>

        {membersData?.invitations.length ? (
          <div className="mt-6 border-t border-border pt-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Pending invites
            </p>
            <div className="space-y-3">
              {membersData.invitations.map((invitation) => (
                <div
                  key={invitation.id}
                  className="flex flex-col gap-3 rounded-xl border border-border bg-surface/70 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">
                      {invitation.email}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {invitation.role} · {invitation.inviteUrl}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void navigator.clipboard?.writeText(invitation.inviteUrl)
                      }
                      className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-hover hover:text-foreground"
                    >
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => removeInvitation(invitation.id)}
                      disabled={busy === `invite:${invitation.id}`}
                      className="rounded-lg border border-error/20 px-3 py-1.5 text-xs font-medium text-error transition-colors hover:bg-error/10 disabled:opacity-50"
                    >
                      Revoke
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {canManageMembers && memberLimitReached && (
          <p className="mt-6 border-t border-border pt-4 text-sm text-muted">
            This plan allows {memberLimit} workspace member
            {memberLimit === 1 ? "" : "s"}. Upgrade to Agency to invite a team.
          </p>
        )}

        {canManageMembers && !memberLimitReached && (
          <form
            onSubmit={inviteMember}
            className="mt-6 grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_140px_auto]"
          >
            <input
              type="email"
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              placeholder="teammate@agency.com"
              className="rounded-xl border border-border bg-surface px-4 py-2 text-sm text-foreground outline-none transition-colors focus:border-accent/40"
              required
            />
            <select
              value={inviteRole}
              onChange={(event) =>
                setInviteRole(event.target.value as "ADMIN" | "MEMBER")
              }
              className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none transition-colors focus:border-accent/40"
            >
              <option value="MEMBER">Member</option>
              <option value="ADMIN">Admin</option>
            </select>
            <button
              type="submit"
              disabled={busy === "invite"}
              className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
            >
              {busy === "invite" ? "Inviting..." : "Invite"}
            </button>
            {memberError && (
              <p className="sm:col-span-3 text-sm text-error">{memberError}</p>
            )}
          </form>
        )}
      </section>

      <section className="glass rounded-2xl p-6">
        <h2 className="text-base font-semibold mb-6">Billing</h2>

        <div className="p-4 rounded-xl bg-gradient-to-r from-indigo-500/10 to-violet-500/10 border border-accent/15">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-foreground">
                {data?.plan ?? "FREE"} Plan
              </p>
              <p className="text-xs text-muted mt-0.5">
                {usage} DMs used this month
              </p>
            </div>
            <button
              onClick={openBillingPortal}
              disabled={busy === "portal"}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-surface border border-border text-foreground hover:border-border-hover transition-colors disabled:opacity-50"
            >
              Billing Portal
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          {[
            { plan: "PRO" as const, price: "$19/mo", features: "10 campaigns · 2,000 DMs/month" },
            { plan: "AGENCY" as const, price: "$49/mo", features: "Unlimited campaigns · 10 accounts · 10,000 DMs/month" },
          ].map((tier) => (
            <div
              key={tier.plan}
              className="flex items-center justify-between py-3 border-b border-border last:border-0"
            >
              <div>
                <p className="text-sm font-medium text-foreground">{tier.plan}</p>
                <p className="text-xs text-muted">{tier.features}</p>
              </div>
              <button
                onClick={() => startCheckout(tier.plan)}
                disabled={busy === tier.plan}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-accent text-white hover:bg-accent-hover transition-colors disabled:opacity-50"
              >
                {busy === tier.plan ? "Opening..." : tier.price}
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
