"use client";

import Link from "next/link";
import { useActionState } from "react";
import { loginWithCredentials, type LoginActionState } from "@/app/login/actions";

interface LoginFormProps {
  callbackUrl: string;
  registerHref: string;
  resetSuccess?: boolean;
}

export default function LoginForm({
  callbackUrl,
  registerHref,
  resetSuccess = false,
}: LoginFormProps) {
  const [state, formAction, isPending] = useActionState<
    LoginActionState,
    FormData
  >(loginWithCredentials, null);

  return (
    <form action={formAction} className="space-y-5">
      <input type="hidden" name="callbackUrl" value={callbackUrl} />

      {resetSuccess && (
        <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          Your password has been updated. Sign in with your new password.
        </div>
      )}

      {state?.error && (
        <div className="rounded-xl border border-rose-400/25 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {state.error}
        </div>
      )}

      <div className="space-y-2">
        <label
          htmlFor="username"
          className="block text-sm font-medium text-foreground"
        >
          Username
        </label>
        <input
          id="username"
          name="username"
          type="text"
          required
          autoComplete="username"
          placeholder="your_username"
          className="w-full px-4 py-3 rounded-xl bg-surface border border-border text-sm text-foreground placeholder:text-zinc-500 focus:border-accent/40 focus:outline-none transition-colors"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label
            htmlFor="password"
            className="block text-sm font-medium text-foreground"
          >
            Password
          </label>
          <Link
            href="/forgot-password"
            className="text-xs font-medium text-cyan-200 hover:text-cyan-100 transition-colors"
          >
            Forgot password?
          </Link>
        </div>
        <input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          placeholder="••••••••"
          className="w-full px-4 py-3 rounded-xl bg-surface border border-border text-sm text-foreground placeholder:text-zinc-500 focus:border-accent/40 focus:outline-none transition-colors"
        />
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition-all hover:shadow-xl hover:shadow-indigo-500/30 disabled:opacity-60"
      >
        {isPending ? "Signing in..." : "Sign in"}
      </button>

      <p className="text-center text-xs text-muted pt-1">
        Don&apos;t have an account?{" "}
        <Link
          href={registerHref}
          className="font-semibold text-foreground hover:text-cyan-200 transition-colors"
        >
          Create one
        </Link>
      </p>
    </form>
  );
}
