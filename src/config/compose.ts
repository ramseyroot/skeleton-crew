// Builds the ports for the active profile and refuses to start when anything is wrong (docs/environments.md section 4).
//
// `compose()` never throws. It returns every problem it finds, so one startup shows all of them.
// `composeOrThrow()` is for the app's entry point: it turns the problems into one readable error.

import { createFanoutReporter } from "../adapters/reporter/fanout.ts";
import { checkWebhookUrl } from "../adapters/reporter/webhook/index.ts";
import type { Ports } from "../lib/step.ts";
import { crossProfileProblems, profileSchema, profiles } from "./profiles.ts";
import type { Profile } from "./profiles.ts";
import { registry } from "./registry.ts";
import type { Registry, Settings } from "./registry.ts";

export type ComposeOptions = {
  /** Usually process.env. */
  env: Record<string, string | undefined>;
  app?: string;
  /** Bump to make every cache entry a miss. */
  cacheSchemaVersion?: number;
  /** For tests. Defaults to the skeleton's profiles. */
  profiles?: Record<string, unknown>;
  /** For tests. Defaults to the real registry. */
  registry?: Registry;
};

export type Composed = {
  profile: Profile;
  app: string;
  /** True for local and dev, false for prod. Read-only information derived from the profile. It selects no adapter. */
  dev: boolean;
  ports: Ports;
  /**
   * Things that do not stop startup but should be seen: an alert adapter left out because its settings are missing.
   * Scripts print them (as GitHub warnings in Actions).
   */
  warnings: string[];
};
export type ComposeResult = { ok: true; value: Composed } | { ok: false; problems: string[] };

const PORT_ORDER = ["clock", "logger", "ids", "database", "cache", "storage", "reporter", "metrics", "auth", "payments", "limiter", "llm"] as const;

export function compose(options: ComposeOptions): ComposeResult {
  const problems: string[] = [];
  const all: Record<string, unknown> = options.profiles ?? profiles;
  const reg = options.registry ?? registry;
  const app = options.app ?? options.env.APP_NAME ?? "skeleton";

  const selected = options.env.APP_ENV;
  if (selected === undefined || selected === "") {
    return { ok: false, problems: [`APP_ENV is not set. Set it to one of: ${Object.keys(all).join(", ")}`] };
  }
  const raw = Object.hasOwn(all, selected) ? all[selected] : undefined;
  if (raw === undefined) {
    return { ok: false, problems: [`APP_ENV is "${selected}", which is not a profile. Use one of: ${Object.keys(all).join(", ")}`] };
  }

  const parsed = profileSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`profile ${selected}: ${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`);
    }
    return { ok: false, problems };
  }
  const profile = parsed.data;

  if (profile.env !== selected) problems.push(`profile ${selected} says env is "${profile.env}"`);

  // Problems that involve other profiles (shared paths, production hosts in dev, non-local hosts in local).
  const others: Record<string, Profile> = {};
  for (const [name, p] of Object.entries(all)) {
    const other = profileSchema.safeParse(p);
    if (other.success) others[name] = other.data;
  }
  for (const problem of crossProfileProblems(others)) problems.push(problem);

  // Each adapter must be registered, and the hosts it reaches must be allowed.
  for (const port of PORT_ORDER) {
    const name = profile.adapters[port];
    const entry = (reg[port] as Record<string, { hosts: readonly string[] } | undefined>)[name];
    if (entry === undefined) {
      problems.push(`profile ${selected} uses ${port} adapter "${name}", which is not registered`);
      continue;
    }
    const outside = entry.hosts.filter((h) => !profile.allowedHosts.includes(h));
    if (outside.length > 0) {
      problems.push(`${port} adapter "${name}" reaches ${outside.join(", ")}, which profile ${selected} does not allow`);
    }
  }

  // Sending reporters: registered, their settings present, their hosts allowed (spec reporter-alerts).
  for (const name of profile.alerts) {
    const entry = reg.reporter[name];
    if (entry === undefined) {
      problems.push(`profile ${selected} lists alert adapter "${name}", which is not registered`);
      continue;
    }
    const outside = entry.hosts.filter((h) => !profile.allowedHosts.includes(h));
    if (outside.length > 0) problems.push(`alert adapter "${name}" reaches ${outside.join(", ")}, which profile ${selected} does not allow`);
  }
  // A missing alert setting leaves that alert out with a warning, so a forgotten secret does not stop a scheduled job
  // (changed 2026-12-08 at the user's request; a bad URL or a host the profile does not allow still stops startup).
  const warnings: string[] = [];
  const alerts = new Set(profile.alerts);
  if (alerts.has("telegram")) {
    const missing = ["ALERT_TELEGRAM_TOKEN", "ALERT_TELEGRAM_CHAT_ID"].filter((k) => !options.env[k]);
    if (missing.length > 0) {
      alerts.delete("telegram");
      warnings.push(`profile ${selected} sends telegram alerts, but ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not set: telegram alerts are off for this run`);
    }
  }
  if (profile.alerts.includes("webhook")) {
    const url = options.env.ALERT_WEBHOOK_URL;
    if (!url) {
      alerts.delete("webhook");
      warnings.push(`profile ${selected} sends webhook alerts, but ALERT_WEBHOOK_URL is not set: webhook alerts are off for this run`);
    } else {
      const checked = checkWebhookUrl(url);
      if (!checked.ok) problems.push(`profile ${selected}: ${checked.problem}`);
      else if (!profile.allowedHosts.includes(checked.host)) problems.push(`alert adapter "webhook" reaches ${checked.host}, which profile ${selected} does not allow`);
    }
  }

  // File paths: the profile's own, otherwise the environment variables.
  const databasePath = profile.paths.database ?? options.env.DATABASE_PATH;
  const storagePath = profile.paths.storage ?? options.env.STORAGE_PATH;
  if (profile.adapters.database === "sqlite" && !databasePath) {
    problems.push(`profile ${selected} uses sqlite, so DATABASE_PATH must be set`);
  }
  if (profile.adapters.storage === "fs" && !storagePath) {
    problems.push(`profile ${selected} uses fs storage, so STORAGE_PATH must be set`);
  }
  if (profile.adapters.payments === "paystack" && !options.env.PAYSTACK_SECRET_KEY) {
    problems.push(`profile ${selected} uses paystack, so PAYSTACK_SECRET_KEY must be set`);
  }
  if (profile.adapters.llm !== "canned") {
    if (!options.env.LLM_MODEL) problems.push(`profile ${selected} uses ${profile.adapters.llm}, so LLM_MODEL must be set`);
    if (!options.env.LLM_API_KEY) problems.push(`profile ${selected} uses ${profile.adapters.llm}, so LLM_API_KEY must be set`);
  }
  if (selected !== "local") {
    const local = all.local as { paths?: { database?: string; storage?: string } } | undefined;
    if (databasePath && databasePath === local?.paths?.database) problems.push(`profile ${selected} must not use the local database path ${databasePath}`);
    if (storagePath && storagePath === local?.paths?.storage) problems.push(`profile ${selected} must not use the local storage path ${storagePath}`);
  }

  if (problems.length > 0) return { ok: false, problems };

  const settings: Settings = {
    app,
    env: profile.env,
    schemaVersion: options.cacheSchemaVersion ?? 1,
    logFormat: profile.logFormat,
    databasePath: databasePath ?? "",
    storagePath: storagePath ?? "",
    paystackSecret: options.env.PAYSTACK_SECRET_KEY ?? "",
    llmModel: options.env.LLM_MODEL ?? "",
    llmKey: options.env.LLM_API_KEY ?? "",
    llmImageModel: options.env.LLM_IMAGE_MODEL ?? "",
    llmAbilities: profile.llm.abilities,
    alertTelegramToken: options.env.ALERT_TELEGRAM_TOKEN ?? "",
    alertTelegramChatId: options.env.ALERT_TELEGRAM_CHAT_ID ?? "",
    alertWebhookUrl: options.env.ALERT_WEBHOOK_URL ?? "",
    alertWebhookSecret: options.env.ALERT_WEBHOOK_SECRET ?? "",
  };
  try {
    const clock = reg.clock[profile.adapters.clock]!.create(settings, {});
    const logger = reg.logger[profile.adapters.logger]!.create(settings, { clock });
    const ids = reg.ids[profile.adapters.ids]!.create(settings, {});
    const database = reg.database[profile.adapters.database]!.create(settings, { clock });
    const cache = reg.cache[profile.adapters.cache]!.create(settings, { clock, logger });
    const storage = reg.storage[profile.adapters.storage]!.create(settings, {});
    const reporter = createFanoutReporter([
      reg.reporter[profile.adapters.reporter]!.create(settings, { logger, clock }),
      ...profile.alerts.filter((name) => alerts.has(name)).map((name) => reg.reporter[name]!.create(settings, { logger, clock })),
    ]);
    const metrics = reg.metrics[profile.adapters.metrics]!.create(settings, { logger });
    const auth = reg.auth[profile.adapters.auth]!.create(settings, { database, clock, ids });
    const payments = reg.payments[profile.adapters.payments]!.create(settings, { clock, ids });
    const limiter = reg.limiter[profile.adapters.limiter]!.create(settings, { database, clock });
    const llm = reg.llm[profile.adapters.llm]!.create(settings, { logger });
    // An ability the adapter cannot provide would only fail at the first call, so it stops startup instead.
    const abilityProblems: string[] = [];
    if (profile.llm.abilities.includes("mediaOut") && !llm.produces.includes("image")) {
      const hint = settings.llmImageModel === "" ? " (LLM_IMAGE_MODEL is not set)" : "";
      abilityProblems.push(`profile ${selected} turns on mediaOut, but the ${profile.adapters.llm} adapter makes no images${hint}`);
    }
    if (profile.llm.abilities.includes("mediaIn") && !(llm.accepts.includes("image") || llm.accepts.includes("file"))) {
      abilityProblems.push(`profile ${selected} turns on mediaIn, but the ${profile.adapters.llm} adapter takes no images or files`);
    }
    if (abilityProblems.length > 0) return { ok: false, problems: abilityProblems };
    const dev = profile.env !== "prod";
    return { ok: true, value: { profile, app, dev, warnings, ports: { env: profile.env, database, cache, storage, clock, ids, logger, reporter, metrics, auth, payments, limiter, llm } } };
  } catch (thrown) {
    return { ok: false, problems: [`could not build the adapters for profile ${selected}: ${thrown instanceof Error ? thrown.message : String(thrown)}`] };
  }
}

export function composeOrThrow(options: ComposeOptions): Composed {
  const result = compose(options);
  if (result.ok) return result.value;
  throw new Error(`Startup stopped. ${result.problems.length} problem(s):\n${result.problems.map((p) => `  - ${p}`).join("\n")}`);
}
