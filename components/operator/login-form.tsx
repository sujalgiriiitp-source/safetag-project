"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Footer } from "@/components/shared/footer";
import { Navbar } from "@/components/shared/navbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { getClientOtpProvider, otpErrorMessage, readApiJson } from "@/lib/api";

type DemoCredentials = {
  username: string;
  password: string;
};

export function OperatorLoginForm({
  demoMode,
  demoCredentials
}: {
  demoMode: boolean;
  demoCredentials: DemoCredentials | null;
}) {
  const router = useRouter();
  const otpProvider = getClientOtpProvider();
  const isEmailMode = otpProvider === "email";
  const [identifier, setIdentifier] = useState("");
  const [code, setCode] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [inviteToken, setInviteToken] = useState("");
  const [username, setUsername] = useState(demoCredentials?.username ?? "");
  const [password, setPassword] = useState(demoCredentials?.password ?? "");
  const [otpSent, setOtpSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [otpError, setOtpError] = useState("");
  const [demoLoginError, setDemoLoginError] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [venueNotice, setVenueNotice] = useState("");
  const [pendingRedirect, setPendingRedirect] = useState("");

  async function copyDemoCredential(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error(`Could not copy ${label.toLowerCase()}. Select and copy it instead.`);
    }
  }

  async function loginWithDemoCredentials() {
    setDemoLoginError("");
    setVerifying(true);
    try {
      const response = await fetch("/api/auth/demo-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password })
      });
      const data = await readApiJson<{ redirectTo?: string }>(response, "Demo login failed");
      setPassword("");
      toast.success("Demo operator signed in");
      router.push(data.redirectTo || "/dashboard");
      router.refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Demo login failed";
      setDemoLoginError(
        message.includes("Too many demo login attempts")
          ? `${message} The local limit resets when the development server restarts.`
          : message
      );
      toast.error(message);
    } finally {
      setVerifying(false);
    }
  }

  async function requestOtp() {
    setSending(true);
    setOtpError("");
    try {
      const response = await fetch("/api/auth/request-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(isEmailMode ? { email: identifier } : { phone: identifier }), purpose: "operator_login", inviteToken: inviteToken || undefined })
      });
      await readApiJson(response, "Unable to send OTP");
      setOtpSent(true);
      toast.success(isEmailMode ? "Verification code sent to your email" : "OTP sent");
    } catch (error) {
      const message = otpErrorMessage(error, "Could not send OTP");
      setOtpError(message);
      toast.error(message);
    } finally {
      setSending(false);
    }
  }

  async function verifyCode() {
    setVerifying(true);
    setOtpError("");
    setVenueNotice("");
    setPendingRedirect("");
    try {
      const response = await fetch("/api/auth/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(isEmailMode ? { email: identifier } : { phone: identifier }), purpose: "operator_login", code, totpCode, inviteToken: inviteToken || undefined, rememberMe })
      });
      const data = await readApiJson<{ redirectTo?: string; venue?: { name: string; isApproved: boolean } | null }>(response, "Could not verify OTP");
      // Login worked, but the operator's venue is still waiting for admin
      // approval. Say so plainly here instead of dropping them on a
      // confusing banner — they can still continue to the counter.
      if (data.venue && !data.venue.isApproved) {
        setVenueNotice(`Logged in, but your venue “${data.venue.name}” is not approved yet. The SafeTag admin must approve it before staff can use the counter. Contact the SafeTag team at teamsafetag@gmail.com.`);
        setPendingRedirect(data.redirectTo || "/dashboard");
        toast.success("Logged in successfully");
        return;
      }
      toast.success("Logged in successfully");
      router.push(data.redirectTo || "/dashboard");
      router.refresh();
    } catch (error) {
      const message = otpErrorMessage(error, "Verification failed");
      setOtpError(message);
      toast.error(message);
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="min-h-dvh bg-gradient-to-br from-slate-900 to-slate-800">
      <Navbar />
      <main className={`mx-auto px-6 py-12 ${demoMode ? "max-w-3xl" : "max-w-md"}`}>
        <div className="grid gap-6">
          {demoMode ? (
            <>
              <section className="rounded-2xl border border-blue-200 bg-white p-5 shadow-xl sm:p-8">
                <p className="mb-3 inline-flex rounded-full bg-blue-100 px-3 py-1 text-xs font-bold tracking-wide text-blue-800">
                  DEMO MODE
                </p>
                <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
                  🚀 TRY THE SAFETAG LIVE DEMO
                </h1>
                <p role="status" className="mt-5 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm font-medium leading-relaxed text-blue-950">
                  DEMO MODE — This presentation uses fictional sample data. No real customer information is used.
                  OTP, Twilio, email notifications, and paid integrations are disabled.
                </p>

                <div className="mt-6 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl bg-slate-50 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Demo username</p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <code className="break-all font-semibold text-slate-900">
                        {demoCredentials?.username ?? "Demo username is not configured"}
                      </code>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!demoCredentials}
                        onClick={() => demoCredentials && copyDemoCredential(demoCredentials.username, "Username")}
                        className="shrink-0"
                      >
                        Copy Username
                      </Button>
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Demo password</p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <code className="break-all font-semibold text-slate-900">
                        {demoCredentials?.password ?? "Demo display password is not configured"}
                      </code>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!demoCredentials}
                        onClick={() => demoCredentials && copyDemoCredential(demoCredentials.password, "Password")}
                        className="shrink-0"
                      >
                        Copy Password
                      </Button>
                    </div>
                  </div>
                </div>

                <ol className="mt-6 grid gap-x-8 gap-y-2 text-sm leading-relaxed text-slate-700 sm:grid-cols-2">
                  <li><strong>STEP 1:</strong> Enter the demo username shown below.</li>
                  <li><strong>STEP 2:</strong> Enter the demo password shown below.</li>
                  <li><strong>STEP 3:</strong> Click &quot;Sign in to Demo&quot;.</li>
                  <li><strong>STEP 4:</strong> Explore the sample dashboard.</li>
                  <li><strong>STEP 5:</strong> Register a sample deposit using fictional visitor details.</li>
                  <li><strong>STEP 6:</strong> Generate and view the QR receipt.</li>
                  <li><strong>STEP 7:</strong> Search for the deposit and verify the return.</li>
                </ol>

                <a
                  href="#demo-login-form"
                  className="mt-6 inline-flex min-h-12 w-full items-center justify-center rounded-lg bg-[#002858] px-6 py-3 text-center font-bold text-white shadow-lg transition hover:bg-[#001f45] focus:outline-none focus:ring-2 focus:ring-[#002858] focus:ring-offset-2 sm:w-auto"
                >
                  Start Demo
                </a>
                {!demoCredentials ? (
                  <p role="alert" className="mt-4 text-sm font-medium text-red-700">
                    Demo display credentials are unavailable or do not match the configured login password.
                    Set DEMO_DISPLAY_PASSWORD to the same local demo password and restart the development server.
                  </p>
                ) : null}
              </section>

              <section className="rounded-2xl border border-blue-200 bg-white p-5 shadow-xl sm:p-8">
                <h2 className="text-xl font-bold text-slate-900">Demo Guide</h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-700">
                  After signing in, explore the dashboard, then create a check-in with made-up visitor details and
                  select the sample items. SafeTag creates a deposit and QR receipt. Use the receipt token in Scan QR
                  to find the deposit, verify the return, and go back to the dashboard to see the updated status.
                </p>
              </section>
            </>
          ) : null}
          <Card id={demoMode ? "demo-login-form" : undefined} className="overflow-hidden rounded-2xl border-0 bg-white shadow-lg">
            <CardHeader>
              <div className="flex items-center gap-3">
                <CardTitle className="text-2xl font-bold text-slate-800">Operator login</CardTitle>
                {demoMode ? <Badge variant="secondary">DEMO MODE</Badge> : null}
              </div>
              <CardDescription>
                {demoMode
                  ? "Enter the presentation credentials shown above to continue."
                  : isEmailMode
                    ? "Email code only. Operators can access only their own venue records and live actions."
                    : "Phone OTP only. Operators can access only their own venue records and live actions."}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
              {demoMode ? (
                <>
                  {demoLoginError ? (
                    <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-950">
                      {demoLoginError}
                    </p>
                  ) : null}
                  <div className="grid gap-2">
                    <label htmlFor="demo-username" className="text-sm font-medium">Demo username</label>
                    <Input
                      id="demo-username"
                      autoComplete="username"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                    />
                  </div>
                  <div className="grid gap-2">
                    <label htmlFor="demo-password" className="text-sm font-medium">Demo password</label>
                    <Input
                      id="demo-password"
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </div>
                  <Button
                    onClick={loginWithDemoCredentials}
                    disabled={verifying || !username || !password || !demoCredentials}
                    className="w-full"
                  >
                    {verifying ? <Spinner /> : null}
                    Sign in to Demo
                  </Button>
                </>
              ) : (
                <>
                  <div className="grid gap-2">
                    <label htmlFor="operator-identifier" className="text-sm font-medium">{isEmailMode ? "Email address" : "Phone number"}</label>
                    <Input
                      id="operator-identifier"
                      type={isEmailMode ? "email" : "tel"}
                      autoComplete={isEmailMode ? "email" : "tel"}
                      value={identifier}
                      onChange={(event) => setIdentifier(event.target.value)}
                      placeholder={isEmailMode ? "you@example.com" : "+919811110001"}
                    />
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <Button onClick={requestOtp} disabled={sending || !identifier} className="w-full">
                      {sending ? <Spinner /> : null}
                      {sending ? "Sending…" : isEmailMode ? "Send email code" : "Send OTP"}
                    </Button>
                    <Badge variant={otpSent ? "success" : "secondary"}>
                      {otpSent ? (isEmailMode ? "Code sent — check your email" : "OTP sent") : (isEmailMode ? "Awaiting email" : "Awaiting phone")}
                    </Badge>
                  </div>
                  {otpError ? (
                    <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm font-medium text-red-800">
                      {otpError}
                    </p>
                  ) : null}
                  <div className="grid gap-2">
                    <label htmlFor="operator-otp" className="text-sm font-medium">{isEmailMode ? "6-digit email code" : "OTP code"}</label>
                    <Input
                      id="operator-otp"
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      placeholder="Enter 6-digit code"
                      maxLength={6}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                    />
                  </div>
                  <Button
                    onClick={verifyCode}
                    disabled={!otpSent || verifying}
                    className="w-full"
                  >
                    {verifying ? <Spinner /> : null}
                    Verify and continue
                  </Button>
                  <details className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <summary className="cursor-pointer text-sm font-semibold text-slate-700">Platform admin / first login options</summary>
                    <div className="mt-3 grid gap-4">
                      <label className="grid gap-2 text-sm font-medium">Platform admin authenticator code (platform admins only)<Input value={totpCode} onChange={(event) => setTotpCode(event.target.value)} autoComplete="one-time-code" inputMode="numeric" maxLength={6} /></label>
                      <label className="grid gap-2 text-sm font-medium">Staff invitation token (first login only)<Input value={inviteToken} onChange={(event) => setInviteToken(event.target.value)} autoComplete="off" /></label>
                    </div>
                  </details>
                  <label className="flex cursor-pointer items-start gap-2 text-sm font-medium"><input type="checkbox" className="mt-0.5 size-4 accent-[#002858]" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} /><span>Remember this device for 30 days (platform admin only — the first login still needs the email code + authenticator code)</span></label>
                  {venueNotice ? (<div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-950"><p>{venueNotice}</p>{pendingRedirect ? <Button className="mt-3 w-full" onClick={() => { router.push(pendingRedirect); router.refresh(); }}>Continue to my counter</Button> : null}</div>) : null}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </main>
      <Footer />
    </div>
  );
}
