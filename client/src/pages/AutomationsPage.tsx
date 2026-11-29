import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BatteryCharging,
  CheckCircle2,
  Clock,
  Flame,
  Play,
  RefreshCw,
  Scissors,
  Trash2,
  Webhook,
  XCircle,
  Zap,
} from "lucide-react";
import {
  automationService,
  formatRelativeTimestamp,
  formatRuleIfThenSummary,
  type AutomationRecipe,
  type AutomationRecipeKey,
  type AutomationRule,
  type AutomationRun,
  type AutomationTriggerType,
  type TestAutomationRuleResult,
  type WebhookFormat,
} from "../features/automations/services/automationService";
import { taskService } from "../features/tasks/services/taskService";
import { habitService } from "../features/habits/services/habitService";
import type { Category, Tag } from "../features/tasks/types";
import type { Habit } from "../features/habits/types";
import { extractApiErrorMessage, getActiveAuthToken } from "../lib/api";
import { subscribeToSse } from "../lib/sseClient";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/toastContextValue";
import { Button } from "../components/ui/Button";
import { InputField, SelectField } from "../components/ui/FormFields";
import { Modal } from "../components/ui/Modal";
import { EmptyState, ErrorBanner, LoadingRows } from "../components/ui/States";

interface RecipePresentation {
  title: string;
  subtitle: string;
  icon: typeof Flame;
  accentClasses: string;
}

const RECIPE_META: Record<AutomationRecipeKey, RecipePresentation> = {
  focus_to_habit: {
    title: "Focus → Habit Auto-Check-In",
    subtitle:
      "Auto-complete a daily habit once focused minutes for a category or tag hit your target.",
    icon: Flame,
    accentClasses:
      "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
  },
  deep_work_webhook: {
    title: "Deep-Work Presence Webhook",
    subtitle:
      "Post status updates to Slack, Discord, or any HTTPS endpoint when focus sessions start or end.",
    icon: Webhook,
    accentClasses:
      "bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300",
  },
  procrastination_breaker: {
    title: "Procrastination Circuit Breaker",
    subtitle:
      "Flag tasks overdue past your threshold with a breakdown tag so you can split them into smaller steps.",
    icon: Scissors,
    accentClasses:
      "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
  },
  fatigue_circuit_breaker: {
    title: "Fatigue Recovery Trigger",
    subtitle:
      "Detect consecutive short abandoned sessions and nudge you to take a reset break or quick win.",
    icon: BatteryCharging,
    accentClasses:
      "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
  },
};

const FALLBACK_RECIPES: AutomationRecipe[] = [
  {
    recipeKey: "focus_to_habit",
    name: "Focus to Habit Auto Check-In",
    description: RECIPE_META.focus_to_habit.subtitle,
    triggerType: "focus.completed",
    actionType: "habit.auto_checkin",
    defaultConditions: { minFocusMinutes: 25 },
    defaultActionConfig: { habitId: "" },
  },
  {
    recipeKey: "deep_work_webhook",
    name: "Deep Work Status Webhook",
    description: RECIPE_META.deep_work_webhook.subtitle,
    triggerType: "focus.started",
    actionType: "webhook.dispatch",
    defaultConditions: {},
    defaultActionConfig: {
      url: "",
      format: "generic",
      activeMessage: "In Deep Work — replies may be delayed",
      clearMessage: "Deep Work complete — back online",
    },
  },
  {
    recipeKey: "procrastination_breaker",
    name: "Procrastination Breaker",
    description: RECIPE_META.procrastination_breaker.subtitle,
    triggerType: "task.overdue_streak",
    actionType: "task.tag_needs_breakdown",
    defaultConditions: { overdueDaysThreshold: 3 },
    defaultActionConfig: { tagName: "needs-breakdown" },
  },
  {
    recipeKey: "fatigue_circuit_breaker",
    name: "Fatigue Circuit Breaker",
    description: RECIPE_META.fatigue_circuit_breaker.subtitle,
    triggerType: "focus.abandoned",
    actionType: "ui.fatigue_nudge",
    defaultConditions: { consecutiveAbandons: 2, maxCompletionRatio: 0.5 },
    defaultActionConfig: { breakMinutes: 15 },
  },
];

function RunStatusPill({ status }: { status: AutomationRun["status"] }) {
  if (status === "SUCCESS") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/70">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        SUCCESS
      </span>
    );
  }
  if (status === "FAILED") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/70">
        <XCircle className="h-3 w-3" aria-hidden="true" />
        FAILED
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-800/80 dark:text-slate-300 dark:ring-slate-700">
      <Clock className="h-3 w-3" aria-hidden="true" />
      SKIPPED
    </span>
  );
}

export function AutomationsPage() {
  const { user } = useAuth();
  const toast = useToast();

  const [recipes, setRecipes] = useState<AutomationRecipe[]>(FALLBACK_RECIPES);
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshingRuns, setRefreshingRuns] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Per-rule busy & inline test feedback state
  const [togglingRuleId, setTogglingRuleId] = useState<string | null>(null);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);
  const [testingRuleId, setTestingRuleId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, TestAutomationRuleResult>
  >({});

  // Recipe configuration modal state
  const [activeRecipe, setActiveRecipe] = useState<AutomationRecipe | null>(
    null,
  );
  const [savingRule, setSavingRule] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Form fields for recipe modal
  const [ruleName, setRuleName] = useState("");
  // focus_to_habit
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [selectedTagId, setSelectedTagId] = useState("");
  const [minFocusMinutes, setMinFocusMinutes] = useState("25");
  const [selectedHabitId, setSelectedHabitId] = useState("");
  // deep_work_webhook
  const [webhookTrigger, setWebhookTrigger] =
    useState<AutomationTriggerType>("focus.started");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookFormat, setWebhookFormat] = useState<WebhookFormat>("generic");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [activeMessage, setActiveMessage] = useState(
    "In Deep Work — replies may be delayed",
  );
  const [clearMessage, setClearMessage] = useState(
    "Deep Work complete — back online",
  );
  // procrastination_breaker
  const [overdueDaysThreshold, setOverdueDaysThreshold] = useState("3");
  const [breakdownTagName, setBreakdownTagName] = useState("needs-breakdown");
  // fatigue_circuit_breaker
  const [consecutiveAbandons, setConsecutiveAbandons] = useState("2");
  const [maxCompletionRatioPct, setMaxCompletionRatioPct] = useState("50");
  const [breakMinutes, setBreakMinutes] = useState("15");

  const loadAll = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const [
        recipeList,
        ruleList,
        runList,
        categoryList,
        tagList,
        habitList,
      ] = await Promise.all([
        automationService.getRecipes().catch(() => FALLBACK_RECIPES),
        automationService.getRules(),
        automationService.getRuns(),
        taskService.listCategories().catch(() => [] as Category[]),
        taskService.listTags().catch(() => [] as Tag[]),
        habitService.list().catch(() => [] as Habit[]),
      ]);
      setRecipes(recipeList.length > 0 ? recipeList : FALLBACK_RECIPES);
      setRules(ruleList);
      setRuns(runList);
      setCategories(categoryList);
      setTags(tagList);
      setHabits(habitList);
    } catch (err) {
      setError(
        extractApiErrorMessage(err, "Could not load your automations."),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshRuns = useCallback(async () => {
    setRefreshingRuns(true);
    try {
      const latest = await automationService.getRuns();
      setRuns(latest);
    } catch {
      // Keep existing log rows on background refresh error
    } finally {
      setRefreshingRuns(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    Promise.all([
      automationService.getRecipes().catch(() => FALLBACK_RECIPES),
      automationService.getRules(),
      automationService.getRuns(),
      taskService.listCategories().catch(() => [] as Category[]),
      taskService.listTags().catch(() => [] as Tag[]),
      habitService.list().catch(() => [] as Habit[]),
    ])
      .then(
        ([recipeList, ruleList, runList, categoryList, tagList, habitList]) => {
          if (cancelled) return;
          setRecipes(recipeList.length > 0 ? recipeList : FALLBACK_RECIPES);
          setRules(ruleList);
          setRuns(runList);
          setCategories(categoryList);
          setTags(tagList);
          setHabits(habitList);
          setError(null);
        },
      )
      .catch((err) => {
        if (cancelled) return;
        setError(
          extractApiErrorMessage(err, "Could not load your automations."),
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Live refresh audit log whenever an automation triggers over the shared SSE stream
  useEffect(() => {
    if (!user) return;
    const apiBase = (import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "");
    const unsubscribe = subscribeToSse({
      url: `${apiBase}/events/stream`,
      getToken: getActiveAuthToken,
      onEvent: ({ event }) => {
        if (event === "automation.triggered") {
          void refreshRuns();
        }
      },
    });
    return unsubscribe;
  }, [user, refreshRuns]);

  const activeRuleCountByRecipe = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const rule of rules) {
      if (rule.recipeKey && rule.enabled) {
        counts[rule.recipeKey] = (counts[rule.recipeKey] ?? 0) + 1;
      }
    }
    return counts;
  }, [rules]);

  const openRecipeModal = (recipe: AutomationRecipe) => {
    setFormError(null);
    setActiveRecipe(recipe);
    setRuleName(RECIPE_META[recipe.recipeKey]?.title ?? recipe.name);

    // Reset defaults from recipe metadata
    setSelectedCategoryId("");
    setSelectedTagId("");
    setMinFocusMinutes(
      String(recipe.defaultConditions?.minFocusMinutes ?? 25),
    );
    setSelectedHabitId(habits[0]?.id ?? "");

    setWebhookTrigger("focus.started");
    setWebhookUrl("");
    setWebhookFormat(
      (recipe.defaultActionConfig?.format as WebhookFormat) ?? "generic",
    );
    setWebhookSecret("");
    setActiveMessage(
      String(
        recipe.defaultActionConfig?.activeMessage ??
          "In Deep Work — replies may be delayed",
      ),
    );
    setClearMessage(
      String(
        recipe.defaultActionConfig?.clearMessage ??
          "Deep Work complete — back online",
      ),
    );

    setOverdueDaysThreshold(
      String(recipe.defaultConditions?.overdueDaysThreshold ?? 3),
    );
    setBreakdownTagName(
      String(recipe.defaultActionConfig?.tagName ?? "needs-breakdown"),
    );

    setConsecutiveAbandons(
      String(recipe.defaultConditions?.consecutiveAbandons ?? 2),
    );
    setMaxCompletionRatioPct(
      String(
        Math.round(
          Number(recipe.defaultConditions?.maxCompletionRatio ?? 0.5) * 100,
        ),
      ),
    );
    setBreakMinutes(String(recipe.defaultActionConfig?.breakMinutes ?? 15));
  };

  const handleSaveRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRecipe) return;
    setFormError(null);

    const trimmedName = ruleName.trim();
    if (!trimmedName) {
      setFormError("Please enter a name for this automation rule.");
      return;
    }

    let triggerType: AutomationTriggerType = activeRecipe.triggerType;
    let conditionsJson: Record<string, unknown> = {};
    let actionConfigJson: Record<string, unknown> = {};

    switch (activeRecipe.recipeKey) {
      case "focus_to_habit": {
        const mins = Number.parseInt(minFocusMinutes, 10);
        if (Number.isNaN(mins) || mins < 1 || mins > 720) {
          setFormError("Minimum focus minutes must be between 1 and 720.");
          return;
        }
        if (!selectedHabitId) {
          setFormError(
            "Select a target habit to auto-check in. Create a habit first if your list is empty.",
          );
          return;
        }
        triggerType = "focus.completed";
        conditionsJson = {
          minFocusMinutes: mins,
          ...(selectedCategoryId ? { categoryId: selectedCategoryId } : {}),
          ...(selectedTagId ? { tagId: selectedTagId } : {}),
        };
        actionConfigJson = { habitId: selectedHabitId };
        break;
      }

      case "deep_work_webhook": {
        const cleanedUrl = webhookUrl.trim();
        if (!cleanedUrl) {
          setFormError("Enter a webhook URL (HTTPS required in production).");
          return;
        }
        triggerType = webhookTrigger;
        conditionsJson = {};
        actionConfigJson = {
          url: cleanedUrl,
          format: webhookFormat,
          ...(webhookSecret.trim() ? { secret: webhookSecret.trim() } : {}),
          ...(activeMessage.trim()
            ? { activeMessage: activeMessage.trim() }
            : {}),
          ...(clearMessage.trim() ? { clearMessage: clearMessage.trim() } : {}),
        };
        break;
      }

      case "procrastination_breaker": {
        const days = Number.parseInt(overdueDaysThreshold, 10);
        if (Number.isNaN(days) || days < 1 || days > 90) {
          setFormError("Overdue days threshold must be between 1 and 90.");
          return;
        }
        const tag = breakdownTagName.trim();
        if (!tag) {
          setFormError("Enter a tag name to apply to overdue tasks.");
          return;
        }
        triggerType = "task.overdue_streak";
        conditionsJson = { overdueDaysThreshold: days };
        actionConfigJson = { tagName: tag };
        break;
      }

      case "fatigue_circuit_breaker": {
        const count = Number.parseInt(consecutiveAbandons, 10);
        const ratio = Number.parseInt(maxCompletionRatioPct, 10);
        const mins = Number.parseInt(breakMinutes, 10);
        if (Number.isNaN(count) || count < 1 || count > 10) {
          setFormError("Consecutive abandoned sessions must be between 1 and 10.");
          return;
        }
        if (Number.isNaN(ratio) || ratio < 5 || ratio > 100) {
          setFormError("Completion threshold must be between 5% and 100%.");
          return;
        }
        if (Number.isNaN(mins) || mins < 5 || mins > 60) {
          setFormError("Suggested break duration must be between 5 and 60 minutes.");
          return;
        }
        triggerType = "focus.abandoned";
        conditionsJson = {
          consecutiveAbandons: count,
          maxCompletionRatio: Number((ratio / 100).toFixed(2)),
        };
        actionConfigJson = { breakMinutes: mins };
        break;
      }
    }

    setSavingRule(true);
    try {
      const created = await automationService.createRule({
        name: trimmedName,
        recipeKey: activeRecipe.recipeKey,
        enabled: true,
        triggerType,
        conditionsJson,
        actionType: activeRecipe.actionType,
        actionConfigJson,
      });
      setRules((prev) => [created, ...prev]);
      setActiveRecipe(null);
      toast.success("Automation enabled", {
        description: created.name,
      });
    } catch (err) {
      setFormError(
        extractApiErrorMessage(err, "Could not save automation rule."),
      );
    } finally {
      setSavingRule(false);
    }
  };

  const handleToggleRule = async (rule: AutomationRule) => {
    setTogglingRuleId(rule.id);
    const nextEnabled = !rule.enabled;
    try {
      const updated = await automationService.updateRule(rule.id, {
        enabled: nextEnabled,
      });
      setRules((prev) =>
        prev.map((item) => (item.id === rule.id ? updated : item)),
      );
      toast.info(nextEnabled ? "Automation resumed" : "Automation paused", {
        description: rule.name,
      });
    } catch (err) {
      toast.error("Could not update rule", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setTogglingRuleId(null);
    }
  };

  const handleTestRule = async (rule: AutomationRule) => {
    setTestingRuleId(rule.id);
    try {
      const result = await automationService.testRule(rule.id);
      setTestResults((prev) => ({ ...prev, [rule.id]: result }));
      if (result.ok) {
        toast.success("Automation test passed", {
          description:
            result.latencyMs !== undefined
              ? `HTTP ${result.statusCode ?? 200} in ${result.latencyMs}ms`
              : result.summary ?? rule.name,
        });
      } else {
        toast.warning("Automation test reported an issue", {
          description: result.error ?? "Check rule configuration.",
        });
      }
      await refreshRuns();
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Automation test failed.");
      setTestResults((prev) => ({
        ...prev,
        [rule.id]: { ok: false, error: msg },
      }));
      toast.error("Automation test failed", { description: msg });
    } finally {
      setTestingRuleId(null);
    }
  };

  const handleDeleteRule = async (rule: AutomationRule) => {
    setDeletingRuleId(rule.id);
    try {
      await automationService.deleteRule(rule.id);
      setRules((prev) => prev.filter((item) => item.id !== rule.id));
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
      toast.info("Automation deleted", { description: rule.name });
      await refreshRuns();
    } catch (err) {
      toast.error("Could not delete rule", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setDeletingRuleId(null);
    }
  };

  const activeCount = useMemo(
    () => rules.filter((r) => r.enabled).length,
    [rules],
  );

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <h1
            className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-3xl"
            style={{ fontFamily: "var(--font-display)" }}
          >
            Automations
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Connect focus sessions, daily habits, and external tools with
            deterministic background rules.
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
          <span>
            <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
              {activeCount}
            </strong>{" "}
            active
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
              {rules.length}
            </strong>{" "}
            total rules
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
              {runs.length}
            </strong>{" "}
            recent runs
          </span>
        </div>
      </header>

      {error && <ErrorBanner message={error} onRetry={loadAll} />}

      {/* Section 1: Quick-Enable Built-in Recipes */}
      <section aria-labelledby="recipes-heading" className="space-y-4">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <h2
              id="recipes-heading"
              className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Quick-enable recipes
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Start from a proven workflow template and tailor it to your
              categories, tags, and habits.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {recipes.map((recipe) => {
            const meta = RECIPE_META[recipe.recipeKey];
            const Icon = meta?.icon ?? Zap;
            const enabledCount = activeRuleCountByRecipe[recipe.recipeKey] ?? 0;

            return (
              <article
                key={recipe.recipeKey}
                className="flex flex-col justify-between gap-4 rounded-xl border border-zinc-200 bg-white p-5 transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-700"
              >
                <div className="flex items-start gap-3.5">
                  <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${meta?.accentClasses ?? "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"}`}
                  >
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {meta?.title ?? recipe.name}
                      </h3>
                      {enabledCount > 0 && (
                        <span className="shrink-0 font-mono text-xs tabular-nums text-emerald-700 dark:text-emerald-400">
                          {enabledCount} active
                        </span>
                      )}
                    </div>
                    <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                      {meta?.subtitle ?? recipe.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-zinc-100 pt-3.5 dark:border-zinc-800/80">
                  <span className="font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                    Trigger: {recipe.triggerType}
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => openRecipeModal(recipe)}
                  >
                    <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                    Configure &amp; Enable
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Section 2: Active & Paused Rules List */}
      <section aria-labelledby="rules-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2
              id="rules-heading"
              className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Active &amp; paused rules
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Pause rules anytime or run a safe test ping to verify your setup.
            </p>
          </div>
        </div>

        {loading ? (
          <LoadingRows count={3} />
        ) : rules.length === 0 ? (
          <EmptyState
            title="No automation rules configured yet"
            description="Choose a recipe above to auto-check habits after focus blocks, dispatch presence webhooks, or guard against fatigue."
          />
        ) : (
          <div className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            {rules.map((rule) => {
              const summary = formatRuleIfThenSummary(rule, {
                categories,
                tags,
                habits,
              });
              const testResult = testResults[rule.id];
              const isBusyToggle = togglingRuleId === rule.id;
              const isBusyTest = testingRuleId === rule.id;
              const isBusyDelete = deletingRuleId === rule.id;

              return (
                <div
                  key={rule.id}
                  className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      aria-label={`${rule.enabled ? "Pause" : "Enable"} ${rule.name}`}
                      disabled={isBusyToggle}
                      onClick={() => void handleToggleRule(rule)}
                      className={`mt-0.5 relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 disabled:opacity-50 dark:focus-visible:ring-offset-zinc-900 ${
                        rule.enabled
                          ? "bg-teal-700 dark:bg-teal-600"
                          : "bg-zinc-300 dark:bg-zinc-700"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                          rule.enabled ? "translate-x-6" : "translate-x-1"
                        }`}
                      />
                    </button>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3
                          className={`text-sm font-semibold ${
                            rule.enabled
                              ? "text-zinc-900 dark:text-zinc-100"
                              : "text-zinc-500 dark:text-zinc-400"
                          }`}
                        >
                          {rule.name}
                        </h3>
                        <span className="text-xs text-zinc-400 dark:text-zinc-500">
                          {rule.enabled ? "Active" : "Paused"}
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                        <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                          IF
                        </span>{" "}
                        {summary.ifText}{" "}
                        <span className="font-semibold text-teal-700 dark:text-teal-400">
                          THEN
                        </span>{" "}
                        {summary.thenText}
                      </p>

                      {testResult && (
                        <p
                          role="status"
                          className={`text-xs font-medium tabular-nums ${
                            testResult.ok
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "text-rose-600 dark:text-rose-400"
                          }`}
                        >
                          {testResult.ok
                            ? testResult.latencyMs !== undefined
                              ? `Test succeeded · HTTP ${testResult.statusCode ?? 200} · ${testResult.latencyMs}ms`
                              : testResult.summary ?? "Configuration verified"
                            : `Test failed · ${testResult.error ?? "Unable to reach endpoint"}`}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={isBusyTest}
                      onClick={() => void handleTestRule(rule)}
                      aria-label={`Test ${rule.name}`}
                    >
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      Test
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      loading={isBusyDelete}
                      onClick={() => void handleDeleteRule(rule)}
                      aria-label={`Delete ${rule.name}`}
                      className="text-zinc-500 hover:bg-rose-50 hover:text-rose-700 dark:text-zinc-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Delete
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Recent Automation Runs (Audit Log) */}
      <section aria-labelledby="runs-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2
              id="runs-heading"
              className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Recent automation runs
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Latest 30 executions and synthetic test pings across your rules.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={refreshingRuns}
            onClick={() => void refreshRuns()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>

        {loading ? (
          <LoadingRows count={3} />
        ) : runs.length === 0 ? (
          <EmptyState
            title="No automation runs recorded yet"
            description="When a rule fires during your workday—or when you click Test on any rule—the execution summary will appear here."
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  <th scope="col" className="px-4 py-3">
                    Rule
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Summary
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    When
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                {runs.map((run) => (
                  <tr
                    key={run.id}
                    className="hover:bg-zinc-50/80 dark:hover:bg-zinc-800/30"
                  >
                    <td className="px-4 py-3 font-medium text-zinc-900 whitespace-nowrap dark:text-zinc-100">
                      {run.ruleName}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <RunStatusPill status={run.status} />
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-600 dark:text-zinc-300">
                      {run.summary}
                    </td>
                    <td
                      className="px-4 py-3 text-right font-mono text-xs tabular-nums text-zinc-500 whitespace-nowrap dark:text-zinc-400"
                      title={new Date(run.executedAt).toLocaleString()}
                    >
                      {formatRelativeTimestamp(run.executedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Recipe Configuration Modal */}
      <Modal
        open={Boolean(activeRecipe)}
        onClose={() => {
          if (!savingRule) setActiveRecipe(null);
        }}
        title={
          activeRecipe
            ? RECIPE_META[activeRecipe.recipeKey]?.title ?? activeRecipe.name
            : "Configure automation"
        }
        description={
          activeRecipe
            ? RECIPE_META[activeRecipe.recipeKey]?.subtitle ??
              activeRecipe.description
            : undefined
        }
      >
        {activeRecipe && (
          <form onSubmit={handleSaveRecipe} className="space-y-4" noValidate>
            {formError && <ErrorBanner message={formError} />}

            <InputField
              label="Rule name"
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
              placeholder="e.g. Deep Study Auto Check-In"
              required
            />

            {activeRecipe.recipeKey === "focus_to_habit" && (
              <>
                <SelectField
                  label="Target habit to check in"
                  value={selectedHabitId}
                  onChange={(e) => setSelectedHabitId(e.target.value)}
                  helperText={
                    habits.length === 0
                      ? "No habits found yet. Create a habit on the Habits page first."
                      : "This daily habit will automatically check in once your focus minutes reach the target."
                  }
                >
                  <option value="">Select a habit…</option>
                  {habits.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </SelectField>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <SelectField
                    label="Filter by category (optional)"
                    value={selectedCategoryId}
                    onChange={(e) => setSelectedCategoryId(e.target.value)}
                  >
                    <option value="">Any category</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </SelectField>

                  <SelectField
                    label="Filter by tag (optional)"
                    value={selectedTagId}
                    onChange={(e) => setSelectedTagId(e.target.value)}
                  >
                    <option value="">Any tag</option>
                    {tags.map((tag) => (
                      <option key={tag.id} value={tag.id}>
                        #{tag.name}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <InputField
                  label="Minimum focused minutes today"
                  type="number"
                  min={1}
                  max={720}
                  value={minFocusMinutes}
                  onChange={(e) => setMinFocusMinutes(e.target.value)}
                  helperText="Counts completed focus sessions today matching your optional category/tag filter."
                />
              </>
            )}

            {activeRecipe.recipeKey === "deep_work_webhook" && (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <SelectField
                    label="Trigger event"
                    value={webhookTrigger}
                    onChange={(e) =>
                      setWebhookTrigger(e.target.value as AutomationTriggerType)
                    }
                  >
                    <option value="focus.started">Focus session started</option>
                    <option value="focus.paused">Focus session paused</option>
                    <option value="focus.completed">
                      Focus session completed
                    </option>
                    <option value="focus.abandoned">
                      Focus session ended early
                    </option>
                  </SelectField>

                  <SelectField
                    label="Payload format"
                    value={webhookFormat}
                    onChange={(e) =>
                      setWebhookFormat(e.target.value as WebhookFormat)
                    }
                  >
                    <option value="generic">Custom JSON</option>
                    <option value="slack">Slack Incoming Webhook</option>
                    <option value="discord">Discord Webhook</option>
                  </SelectField>
                </div>

                <InputField
                  label="Webhook URL"
                  type="url"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://hooks.slack.com/services/..."
                  helperText="Public HTTPS URLs only (private network addresses are blocked)."
                  required
                />

                <InputField
                  label="Signing secret (optional)"
                  type="password"
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                  placeholder="Adds X-FocusFlow-Signature header"
                />

                <InputField
                  label="Active focus message"
                  value={activeMessage}
                  onChange={(e) => setActiveMessage(e.target.value)}
                />

                <InputField
                  label="Clear / finished message"
                  value={clearMessage}
                  onChange={(e) => setClearMessage(e.target.value)}
                />
              </>
            )}

            {activeRecipe.recipeKey === "procrastination_breaker" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <InputField
                  label="Overdue days threshold"
                  type="number"
                  min={1}
                  max={90}
                  value={overdueDaysThreshold}
                  onChange={(e) => setOverdueDaysThreshold(e.target.value)}
                  helperText="Tasks overdue this many days get tagged automatically."
                />

                <InputField
                  label="Tag name to apply"
                  value={breakdownTagName}
                  onChange={(e) => setBreakdownTagName(e.target.value)}
                  placeholder="needs-breakdown"
                  helperText="Created automatically if it doesn't exist yet."
                />
              </div>
            )}

            {activeRecipe.recipeKey === "fatigue_circuit_breaker" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <InputField
                  label="Short abandons in a row"
                  type="number"
                  min={1}
                  max={10}
                  value={consecutiveAbandons}
                  onChange={(e) => setConsecutiveAbandons(e.target.value)}
                />

                <InputField
                  label="Max completion (%)"
                  type="number"
                  min={5}
                  max={100}
                  value={maxCompletionRatioPct}
                  onChange={(e) => setMaxCompletionRatioPct(e.target.value)}
                />

                <InputField
                  label="Suggested break (min)"
                  type="number"
                  min={5}
                  max={60}
                  value={breakMinutes}
                  onChange={(e) => setBreakMinutes(e.target.value)}
                />
              </div>
            )}

            <div className="flex items-center justify-end gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <Button
                type="button"
                variant="secondary"
                disabled={savingRule}
                onClick={() => setActiveRecipe(null)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={savingRule}>
                Save &amp; Enable
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
