import React, { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  ArrowRight,
  CalendarClock,
  Check,
  Flame,
  ListChecks,
  Moon,
  Sun,
  Timer,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import {
  loginFormSchema,
  registerFormSchema,
  type LoginFormValues,
  type RegisterFormValues,
} from "../features/auth/validation";
import { extractApiErrorMessage } from "../lib/api";
import { isFirebaseEnabled } from "../lib/firebase";
import { getBrowserTimezone } from "../utils/dates";
import { Button } from "../components/ui/Button";
import { InputField, PasswordField } from "../components/ui/FormFields";
import { ErrorBanner } from "../components/ui/States";
import { BrandMark } from "../components/ui/BrandMark";
import { useToast } from "../context/toastContextValue";

function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  const { theme, toggleTheme } = useAuth();

  return (
    <div className="grid min-h-screen bg-canvas text-ink lg:grid-cols-12">
      {/* Left Architectural Brand Showcase */}
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r border-zinc-800/80 bg-[#0D1117] p-11 text-zinc-100 lg:col-span-5 lg:flex xl:p-14">
        {/* Subtle precision hairline grid texture */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              "linear-gradient(to right, #94a3b8 1px, transparent 1px), linear-gradient(to bottom, #94a3b8 1px, transparent 1px)",
            backgroundSize: "40px 40px",
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-32 -left-24 h-80 w-80 rounded-full bg-teal-500/12 blur-3xl"
        />

        <div className="relative z-10 flex items-center justify-between">
          <div className="inline-flex items-center gap-2.5">
            <span
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-teal-500/15 text-teal-300 ring-1 ring-inset ring-teal-400/30"
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5">
                <rect x="3.5" y="4.5" width="17" height="3.2" rx="1.6" fill="currentColor" />
                <rect x="3.5" y="10.4" width="12.2" height="3.2" rx="1.6" fill="#14B8A6" />
                <rect x="3.5" y="16.3" width="7.4" height="3.2" rx="1.6" fill="currentColor" fillOpacity="0.5" />
                <circle cx="18.2" cy="17.9" r="2.2" fill="#14B8A6" />
              </svg>
            </span>
            <span className="font-display text-base font-semibold tracking-tight text-white">
              FocusFlow
            </span>
          </div>
          <span className="font-mono text-[11px] text-zinc-400">
            Workspace
          </span>
        </div>

        <div className="relative z-10 my-auto max-w-md space-y-8 py-10">
          <div className="space-y-3.5">
            <h1 className="font-display text-3xl font-semibold leading-[1.18] tracking-[-0.025em] text-white xl:text-[34px]">
              Decide what matters today, then finish it without noise.
            </h1>
            <p className="text-sm leading-6 text-zinc-400">
              One calm system connecting realistic daily capacity, time-blocked
              execution, habit cadence, and distraction-free deep work.
            </p>
          </div>

          {/* Authentic Product Architecture Snapshot */}
          <div
            aria-hidden="true"
            className="rounded-xl border border-zinc-800/90 bg-[#131922]/95 p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-zinc-800/80 pb-3">
              <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                <Timer className="h-3.5 w-3.5 text-teal-400" />
                <span>Deep Focus · Q4 Architecture Spec</span>
              </div>
              <span className="font-mono text-xs font-semibold tabular-nums text-teal-300">
                24:18
              </span>
            </div>

            <div className="mt-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>Daily calibrated capacity</span>
                <span className="font-mono tabular-nums text-zinc-200">
                  4h 20m / 6h 00m
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                <div className="h-full w-[72%] rounded-full bg-teal-400" />
              </div>

              <div className="grid grid-cols-3 gap-2 pt-2">
                <div className="rounded-lg border border-zinc-800/80 bg-[#0E131B] px-2.5 py-2">
                  <p className="text-[10px] text-zinc-500">Tasks today</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                    4 / 5
                  </p>
                </div>
                <div className="rounded-lg border border-zinc-800/80 bg-[#0E131B] px-2.5 py-2">
                  <p className="text-[10px] text-zinc-500">Focus blocks</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                    3 done
                  </p>
                </div>
                <div className="rounded-lg border border-zinc-800/80 bg-[#0E131B] px-2.5 py-2">
                  <p className="text-[10px] text-zinc-500">Habit streak</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-teal-300">
                    14d
                  </p>
                </div>
              </div>
            </div>
          </div>

          <ul className="grid grid-cols-1 gap-3.5 pt-1 text-xs text-zinc-300">
            <li className="flex items-center gap-2.5">
              <ListChecks className="h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
              <span>Prioritized backlog with personal velocity calibration</span>
            </li>
            <li className="flex items-center gap-2.5">
              <CalendarClock className="h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
              <span>Energy-aware time-blocking synced with Google Calendar</span>
            </li>
            <li className="flex items-center gap-2.5">
              <Flame className="h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
              <span>Timezone-accurate habit cadence and server-synced focus timer</span>
            </li>
          </ul>
        </div>

        <p className="relative z-10 text-xs text-zinc-500">
          Keyboard-first productivity · Built for sustained daily execution
        </p>
      </aside>

      {/* Right Form Surface */}
      <div className="relative flex flex-col justify-between px-4 py-6 sm:px-8 lg:col-span-7 lg:py-10">
        <div className="flex items-center justify-between">
          <div className="lg:hidden">
            <BrandMark size="sm" />
          </div>
          <div className="ml-auto">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface text-ink-secondary shadow-2xs transition-colors hover:bg-subtle hover:text-ink"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4 text-amber-400" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <div className="mx-auto my-auto w-full max-w-[430px] py-8">
          <div className="surface-elevated rounded-2xl p-6 sm:p-8">
            <div className="mb-6 space-y-1.5">
              <h2 className="font-display text-2xl font-semibold tracking-tight text-ink">
                {title}
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">{subtitle}</p>
            </div>
            {children}
          </div>
        </div>

        <p className="text-center text-xs text-ink-muted lg:text-right">
          FocusFlow · Private workspace
        </p>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { login, loginWithGoogle } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [serverError, setServerError] = useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);

  const redirectTo =
    (location.state as { from?: string } | null)?.from || "/dashboard";

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginFormSchema),
    defaultValues: { email: "", password: "" },
  });

  const onSubmit = async (values: LoginFormValues) => {
    setServerError(null);
    try {
      await login(values);
      toast.success("Signed in", { description: "Welcome back to FocusFlow." });
      navigate(redirectTo, { replace: true });
    } catch (error) {
      setServerError(
        extractApiErrorMessage(error, "Invalid email or password."),
      );
    }
  };

  const handleGoogleSignIn = async () => {
    setServerError(null);
    setGoogleLoading(true);
    try {
      await loginWithGoogle();
      navigate(redirectTo, { replace: true });
    } catch (error) {
      setServerError(
        extractApiErrorMessage(error, "Google sign-in was cancelled or failed."),
      );
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to pick up your tasks, schedule, and focus sessions."
    >
      <div className="space-y-5">
        {serverError && <ErrorBanner message={serverError} />}

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <InputField
            label="Email address"
            type="email"
            autoComplete="email"
            placeholder="you@company.com"
            error={errors.email?.message}
            {...register("email")}
          />

          <PasswordField
            label="Password"
            autoComplete="current-password"
            placeholder="Enter your password"
            error={errors.password?.message}
            {...register("password")}
          />

          <Button
            type="submit"
            size="lg"
            loading={isSubmitting}
            className="mt-1 w-full"
          >
            <span>Sign in</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </form>

        {isFirebaseEnabled && (
          <>
            <div className="relative py-1">
              <div className="absolute inset-0 flex items-center" aria-hidden="true">
                <div className="w-full border-t border-line" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-elevated px-2.5 text-ink-muted">
                  or continue with
                </span>
              </div>
            </div>

            <Button
              variant="secondary"
              size="lg"
              loading={googleLoading}
              onClick={handleGoogleSignIn}
              className="w-full"
            >
              Continue with Google
            </Button>
          </>
        )}

        <p className="border-t border-line pt-4 text-center text-sm text-ink-secondary">
          New to FocusFlow?{" "}
          <Link
            to="/register"
            className="font-medium text-brand hover:underline"
          >
            Create an account
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { register: registerUser, loginWithGoogle } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerFormSchema),
    defaultValues: { name: "", email: "", password: "", confirmPassword: "" },
  });

  const onSubmit = async (values: RegisterFormValues) => {
    setServerError(null);
    try {
      await registerUser({
        name: values.name,
        email: values.email,
        password: values.password,
        timezone: getBrowserTimezone(),
      });
      toast.success("Account created", {
        description: "Your FocusFlow workspace is ready.",
      });
      navigate("/dashboard", { replace: true });
    } catch (error) {
      setServerError(
        extractApiErrorMessage(error, "Unable to create your account."),
      );
    }
  };

  const handleGoogleSignIn = async () => {
    setServerError(null);
    setGoogleLoading(true);
    try {
      await loginWithGoogle();
      navigate("/dashboard", { replace: true });
    } catch (error) {
      setServerError(
        extractApiErrorMessage(error, "Google sign-in was cancelled or failed."),
      );
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <AuthShell
      title="Create your workspace"
      subtitle="Start organizing tasks, daily capacity, and deep work in under a minute."
    >
      <div className="space-y-5">
        {serverError && <ErrorBanner message={serverError} />}

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <InputField
            label="Full name"
            type="text"
            autoComplete="name"
            placeholder="Alex Rivera"
            error={errors.name?.message}
            {...register("name")}
          />

          <InputField
            label="Email address"
            type="email"
            autoComplete="email"
            placeholder="you@company.com"
            error={errors.email?.message}
            {...register("email")}
          />

          <PasswordField
            label="Password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            helperText="Use 8 or more characters."
            error={errors.password?.message}
            {...register("password")}
          />

          <PasswordField
            label="Confirm password"
            autoComplete="new-password"
            placeholder="Re-enter your password"
            error={errors.confirmPassword?.message}
            {...register("confirmPassword")}
          />

          <Button
            type="submit"
            size="lg"
            loading={isSubmitting}
            className="mt-1 w-full"
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            <span>Create account</span>
          </Button>
        </form>

        {isFirebaseEnabled && (
          <>
            <div className="relative py-1">
              <div className="absolute inset-0 flex items-center" aria-hidden="true">
                <div className="w-full border-t border-line" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-elevated px-2.5 text-ink-muted">
                  or continue with
                </span>
              </div>
            </div>

            <Button
              variant="secondary"
              size="lg"
              loading={googleLoading}
              onClick={handleGoogleSignIn}
              className="w-full"
            >
              Continue with Google
            </Button>
          </>
        )}

        <p className="border-t border-line pt-4 text-center text-sm text-ink-secondary">
          Already have an account?{" "}
          <Link to="/login" className="font-medium text-brand hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
