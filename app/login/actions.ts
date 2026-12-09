"use server";

import { AuthError } from "next-auth";
import { signIn } from "@/lib/auth";

export type LoginActionState = {
  error?: string;
} | null;

function sanitizeCallbackUrl(raw: string): string {
  if (raw.startsWith("/") && !raw.startsWith("//")) {
    return raw;
  }
  return "/dashboard";
}

export async function loginWithCredentials(
  _prevState: LoginActionState,
  formData: FormData
): Promise<LoginActionState> {
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const callbackUrl = sanitizeCallbackUrl(
    String(formData.get("callbackUrl") ?? "/dashboard")
  );

  if (!username || !password) {
    return { error: "Username and password are required." };
  }

  try {
    await signIn("credentials", {
      username,
      password,
      redirectTo: callbackUrl,
    });
    return null;
  } catch (error) {
    if (error instanceof AuthError) {
      return { error: "Invalid username or password." };
    }
    throw error;
  }
}
