// Profiles: named sets of adapter choices and settings (docs/environments.md).
// The active profile comes from APP_ENV and is validated at startup (config/compose.ts).
//
// This file is loaded on its own by the conformance checker (R23), so it imports only zod and no app code.
//
// The skeleton can only name adapters that exist. `dev` and `prod` therefore reuse the local-capable adapters
// (sqlite, fs) with paths that must come from environment variables, so they can never silently share the
// local files. An app replaces them with its own adapters (PocketBase, Supabase, R2, ...) when it has them.
//
// Gating: `reporter` and `metrics` are none or memory in local and dev, and never none in prod. That is how "dev"
// turns tracking off. The `dev` boolean that compose() returns is only information derived from this profile.

import { z } from "zod";

const ENVS = ["local", "dev", "prod"] as const;

/** The AI abilities (src/ports/llm.ts). Written out here because this file imports only zod. A test checks they match. */
export const LLM_ABILITIES = ["text", "json", "tools", "chat", "mediaIn", "mediaOut"] as const;

/** The sending reporters a profile can list in `alerts`. */
export const ALERT_ADAPTERS = ["telegram", "webhook"] as const;

export const profileSchema = z
  .object({
    env: z.enum(ENVS),
    adapters: z
      .object({
        logger: z.enum(["console", "memory"]),
        clock: z.enum(["system", "fixed"]),
        ids: z.enum(["uuid", "sequence"]),
        database: z.enum(["memory", "sqlite"]),
        cache: z.enum(["memory", "null"]),
        storage: z.enum(["memory", "fs"]),
        reporter: z.enum(["none", "memory", "log"]),
        metrics: z.enum(["none", "memory", "log"]),
        auth: z.enum(["local", "memory"]),
        payments: z.enum(["fake", "paystack", "none"]),
        limiter: z.enum(["memory", "database"]),
        llm: z.enum(["canned", "anthropic", "openai", "gemini"]),
      })
      .strict(),
    /** Hosts this profile may reach. Every adapter declares the hosts it reaches, and each must be in this list. */
    allowedHosts: z.array(z.string().min(1)),
    /** Where file-based adapters keep data. When missing, the path comes from DATABASE_PATH and STORAGE_PATH. */
    paths: z
      .object({
        database: z.string().min(1).optional(),
        storage: z.string().min(1).optional(),
      })
      .strict(),
    logFormat: z.enum(["json", "pretty"]),
    /**
     * The AI abilities this app uses. `text` and `json` are on by default. `tools`, `chat`, `mediaIn` and `mediaOut` cost
     * more or carry more risk, so each is a choice. The registry refuses a call that uses an ability that is off.
     */
    llm: z.object({ abilities: z.array(z.enum(LLM_ABILITIES)).default(["text", "json"]) }).strict().default({ abilities: ["text", "json"] }),
    /**
     * Sending reporters, used beside `adapters.reporter` (spec reporter-alerts). Each needs its settings: telegram
     * ALERT_TELEGRAM_TOKEN and ALERT_TELEGRAM_CHAT_ID, webhook ALERT_WEBHOOK_URL (and ALERT_WEBHOOK_SECRET to sign).
     */
    alerts: z.array(z.enum(ALERT_ADAPTERS)).default([]),
  })
  .strict()
  .superRefine((profile, ctx) => {
    if (profile.env !== "local") {
      if (profile.adapters.clock !== "system") {
        ctx.addIssue({ code: "custom", path: ["adapters", "clock"], message: `${profile.env} must use the system clock` });
      }
      if (profile.adapters.ids !== "uuid") {
        ctx.addIssue({ code: "custom", path: ["adapters", "ids"], message: `${profile.env} must use uuid ids` });
      }
    }
    // Gating: development sends nothing to tracking services, production always sends.
    for (const port of ["reporter", "metrics"] as const) {
      const adapter = profile.adapters[port];
      if (profile.env === "prod" && adapter === "none") {
        ctx.addIssue({ code: "custom", path: ["adapters", port], message: `prod must report: ${port} cannot be "none"` });
      }
      if (profile.env !== "prod" && adapter === "log") {
        ctx.addIssue({ code: "custom", path: ["adapters", port], message: `${profile.env} must not send ${port} to tracking: use "none" or "memory"` });
      }
    }
    // Alerts: development never alerts anyone, and each sending adapter is listed once.
    if ((profile.env === "local" || profile.env === "dev") && profile.alerts.length > 0) {
      ctx.addIssue({ code: "custom", path: ["alerts"], message: `${profile.env} must not send alerts: use []` });
    }
    if (new Set(profile.alerts).size !== profile.alerts.length) {
      ctx.addIssue({ code: "custom", path: ["alerts"], message: "each alert adapter may be listed once" });
    }
    // Platform parts: prod keeps no accounts or counters in memory and takes no fake payments. Outside prod there is no
    // live provider (Paystack uses one host for test and live, so dev may not share it with prod).
    if (profile.env === "prod") {
      for (const port of ["auth", "limiter"] as const) {
        if (profile.adapters[port] === "memory") {
          ctx.addIssue({ code: "custom", path: ["adapters", port], message: `prod must not keep ${port === "auth" ? "accounts and sessions" : "rate limit counters"} in memory` });
        }
      }
      if (profile.adapters.payments === "fake") {
        ctx.addIssue({ code: "custom", path: ["adapters", "payments"], message: "prod must not use the fake payment provider: use paystack, or none if the app has no billing" });
      }
    } else if (profile.adapters.payments === "paystack") {
      ctx.addIssue({ code: "custom", path: ["adapters", "payments"], message: `${profile.env} must not use paystack: use fake` });
    }
    // Only prod may call a real model provider. Outside prod the answers are canned, so no test or local run spends money.
    if (profile.env !== "prod" && profile.adapters.llm !== "canned") {
      ctx.addIssue({ code: "custom", path: ["adapters", "llm"], message: `${profile.env} must not use ${profile.adapters.llm}: use canned` });
    }
    if (profile.env === "prod") {
      for (const port of ["database", "storage"] as const) {
        if (profile.adapters[port] === "memory") {
          ctx.addIssue({ code: "custom", path: ["adapters", port], message: "prod must not keep data in memory" });
        }
      }
    }
  });

export type Profile = z.infer<typeof profileSchema>;
export type ProfileName = (typeof ENVS)[number];

export const profiles = {
  local: {
    env: "local",
    adapters: { logger: "console", clock: "system", ids: "uuid", database: "sqlite", cache: "memory", storage: "fs", reporter: "none", metrics: "none", auth: "local", payments: "fake", limiter: "memory", llm: "canned" },
    allowedHosts: ["localhost", "127.0.0.1"],
    paths: { database: ".data/local/app.db", storage: ".data/local/files" },
    logFormat: "pretty",
    llm: { abilities: ["text", "json"] },
    alerts: [],
  },
  dev: {
    env: "dev",
    adapters: { logger: "console", clock: "system", ids: "uuid", database: "sqlite", cache: "memory", storage: "fs", reporter: "none", metrics: "none", auth: "local", payments: "fake", limiter: "memory", llm: "canned" },
    allowedHosts: [],
    paths: {},
    logFormat: "json",
    llm: { abilities: ["text", "json"] },
    alerts: [],
  },
  prod: {
    env: "prod",
    adapters: { logger: "console", clock: "system", ids: "uuid", database: "sqlite", cache: "null", storage: "fs", reporter: "log", metrics: "log", auth: "local", payments: "paystack", limiter: "database", llm: "canned" },
    allowedHosts: ["api.paystack.co"],
    paths: {},
    logFormat: "json",
    llm: { abilities: ["text", "json"] },
    alerts: [],
  },
} as const satisfies Record<ProfileName, unknown>;

/**
 * Problems that involve more than one profile. `profileSchema` checks each profile alone.
 * Returns readable messages, empty when everything is consistent.
 */
export function crossProfileProblems(all: Record<string, Profile>): string[] {
  const problems: string[] = [];
  const local = all.local;
  if (local) {
    const outside = local.allowedHosts.filter((h) => !["localhost", "127.0.0.1", "::1"].includes(h));
    if (outside.length > 0) problems.push(`profile local may only allow local hosts, but lists: ${outside.join(", ")}`);
  }
  const prod = all.prod;
  if (prod) {
    for (const name of Object.keys(all)) {
      if (name === "prod") continue;
      const shared = (all[name]?.allowedHosts ?? []).filter((h) => prod.allowedHosts.includes(h));
      if (shared.length > 0) problems.push(`profile ${name} lists production host(s): ${shared.join(", ")}`);
    }
  }
  const seen = new Map<string, string>();
  for (const [name, p] of Object.entries(all)) {
    for (const kind of ["database", "storage"] as const) {
      const path = p.paths[kind];
      if (path === undefined) continue;
      const other = seen.get(`${kind}:${path}`);
      if (other !== undefined) problems.push(`profiles ${other} and ${name} share the ${kind} path ${path}`);
      else seen.set(`${kind}:${path}`, name);
    }
  }
  return problems;
}
