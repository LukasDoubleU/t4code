# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Click **Usage** in the sidebar, press `mod+u` (web/desktop outside terminals), or pick **Usage** on mobile.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, GitHub Copilot, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Cache savings** compare the price of cached input with the full input price. A provider can report the total charge even when those rates are missing. Usage then shows **Unavailable** for savings. A partial amount covers only the cached input with known rates.
- **Show in Usage**: T3 Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent with **Show in Usage** in **Settings → Providers**. Grok Build, OpenCode Go, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<t3-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `COPILOT_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.

## See your year in Wrapped

**T3 Code Wrapped 2026** is a short story about your year: your models, your hours, and what your agents did across all your computers. It ends with a card you can share.

- **Open it**: Click the gift in the sidebar, run **Open Wrapped 2026** from the command palette, or type `/wrapped` in the composer. On mobile, it is at the top of **Usage**.
- **All your computers**: Every connected environment counts. One that is offline still counts if this device read it before. An environment on an older T3 Code is read from its threads, so some numbers are missing.
- **Other tools**: Wrapped can compare T3 Code with what your agents cost everywhere. That uses the same permission as Usage, so it asks first. Changing it later in **Settings → Providers** changes both.
- **Prices** are API-equivalent estimates, not what you paid, and start when T3 Code began storing token counts.
- **Privacy**: Rankings are looked up on your device, so Wrapped itself sends no numbers anywhere. The card has no project names, computer names, or prices.

## Read usage from the CLI

Run these commands on the machine hosting your T3 Code server. Each prints one JSON object for the running local environment. Use `--base-dir /path/to/t3-home` or `T3CODE_HOME` to select another local server.

```sh
t3 usage limits
t3 usage tokens
t3 usage cost --since 2026-09-01 --until 2026-09-26
```

`limits` reads cached quotas, counts duplicate accounts once, and reports remaining percentages, reset times, and when each account was checked. HTTP quotas appear under `quotaSources`. Check `notices` for failed readings. The command never refreshes providers or spends reset credits.

`tokens` and `cost` report daily totals by model. Each date defaults to today in UTC. Both dates are inclusive. Token totals count reasoning tokens once. Costs estimate what the same usage would cost at API rates. In `cost`, check `cacheSavingsStatus` before using `cacheSavingsUsd`. Check `unpricedRecords` for records with no known price and `accessRequests` for providers awaiting usage access in the app.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<t3-home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Subscription limits

**Usage → Limits** pools subscription quotas per provider across connected environments and hubs (deduplicating the same account signed in on multiple machines).

- **In chat**: Run `/usage-limits` in the composer to view the current model's snapshot without running the agent, or enable **Settings → Appearance → Thread details → Usage limits** (web/desktop). Drag the grip at an item's left edge to move it on the thread details card.
- **Reset credits**: Click an account segment/row to inspect plan details and redeem banked Codex/Claude reset credits via **Use reset** (Claude resets unavailable on macOS Keychain logins).
- **Provider notes**:
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a Go API key (`OPENCODE_API_KEY`).
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Google sign-ins report the Gemini and Claude/GPT 5-hour and weekly limits through `agy usage`, which needs Antigravity 1.5.22 or newer. The same Google account is not matched across environments, so it can appear once per environment. Managed accounts for which Google returns no quota numbers show a single note with a link instead.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - Pure API-key accounts generally do not report subscription limits.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas from your home screen.

### Use the next account

With more than one Claude or Codex account, **Use next** at the top of **Usage → Limits** names the
account for your next thread, with the name it has in **Settings → Providers**, and ranks the others
with the reason for each place. An account is ready when its session has at least 25% left (change
this next to **Use next**) and its weekly quota is not used up. Ready accounts are ordered by the
weekly quota that would expire unused, per day until the weekly reset; more session room, then the
sooner session reset, break ties. Accounts that are not ready follow with when they become ready,
and missing or out-of-date readings come last. Banked reset credits are shown but do not change the
order. If Claude reports a weekly allowance for a single model, such as Opus, it counts until you
choose the model you use next.

New threads start on that account by themselves, with the same model and options where it offers
them. Only accounts signed in on the thread's environment count, and the model picker marks the
recommended one. A new thread follows new readings only while its prompt is empty; once you type,
it keeps its account until you send or clear the prompt. An account you choose by hand stays while
the new thread is open; the next time you open an empty new thread, it starts on the recommended
account again with the model you chose. An account without limit readings, such as one billing an
API key, stays as it is. Turn off **Start new threads on the recommended account** next to **Use
next** to keep your usual default; like the session room, the choice is remembered per device.
Agents see the same ranking at the default 25% session room:
`orchestrator_capabilities` gives each account its place, whether it is recommended, and why.
There, and for the moves at the usage limit below, an account with an ultracode session at work
(a turn with **Ultracode** on, or background agents and commands it left running) ranks after the
ready accounts that are idle, with the reason "busy: ultracode session". Such a session can use up
its account within one turn. Busy only lowers the place: with no idle account ready, the busy one
is still recommended. **Use next** in **Usage → Limits** and new threads do not take this into
account.

A thread that already exists keeps its account until the account runs out. When a turn stops on
the account's usage limit, T3 resumes it once on the account **Use next** recommends, ranked for
the thread's model, with the same model and options, and the thread notes the move. Like
**Resume**, it sends no new prompt. Messages that
were waiting behind that turn follow it. A turn about to start on an account whose reading already
shows a used-up window starts on the recommended account instead. The thread stays on its new
account when the old one resets, and nothing moves threads for any other reason. If no other
account is ready, the turn stops as before and the thread names the account that frees up first.
If the used-up account still runs background agents or commands, moving would end them, so the
thread stays and says so. It moves when a finished background task wakes it and nothing else is
still running; otherwise it waits for the reset like any limited thread.
A Claude thread takes its session to the new account, and the agent is asked to resume workflows
that did not finish; see [separate accounts](./providers-claude.md#multiple-accounts-and-presets).
This also covers turns that agents and scheduled tasks start, and each environment uses its own
accounts. Delegated tasks stop as before, so the agent that started one can choose how to go on.
To keep a thread on its account, click its title in the header, choose **More → At the usage
limit**, and pick **Stay on this account**.

A Claude account can also spend its banked resets by itself: turn on **Use banked resets
automatically** for it in **Settings → Providers**. When a turn on that account stops on its usage
limit, T3 redeems a reset that refills the used-up window, the one expiring first, if no other
account is ready and the wait is longer than 6 hours, or if the reset expires within 48 hours. The
turn then resumes on the same account, and the thread names the reset it used and how many are left.
Other turns that stop on that account's limit in the next 10 minutes resume there too, without
spending another reset.
Resets are only redeemed at a usage limit, never on a timer. The same switch lets agents see and
redeem the account's resets through `orchestrator_capabilities` and `redeem_banked_reset`; with it
off, agents only see them.

## Fall back to other providers

A fallback chain keeps agents working when a provider's quota runs out. It is an ordered list of
provider accounts, each with a model, for example an Antigravity subscription, then Antigravity
with a Gemini API key, then a Codex subscription, then OpenRouter through OpenCode as the last
resort. Set it in **Settings → Threads → Provider fallback**. A project can follow the
environment's chain, use its own, or turn it off; the chain is off until you add entries, and
agents cannot change it.

A thread whose model is on the chain moves when its provider reports that the quota or credit is
spent. Its turn continues on the next ready entry in a new session that gets the thread's
summary and a note saying where the previous attempt was cut off, so the agent checks before it
repeats anything. Each entry is tried at most once per turn. A spent entry rests until its reset
time, or for 10 minutes doubling up to 6 hours when the provider gives none. An entry that is
out of credit stays off until you choose **Re-enable** next to it. New turns start on the first
ready entry, so an earlier entry takes over again once it resets. When no entry is ready, the
thread asks for your attention and names the entry that frees up first; a schedule that runs out
of entries three times in a row pauses itself.

Entries that bill per use can have a monthly budget and a per-run ceiling, and entries that use the
same key can share one budget group. Each run reserves its ceiling before it starts and is
stopped when it reaches it; its turn then moves on, or stops at the last entry. A run is charged
what the provider reports, else its cost at list price (see custom model prices above), else the
whole ceiling. OpenCode reports its cost as it goes, so it suits OpenRouter best; Pi reports no
cost while it runs, so a Pi run is charged its ceiling and is not stopped partway.

These budgets are T3's own count. The real safety net is the limit on the key itself: OpenRouter
lets you cap each key, and T3 refuses an OpenRouter entry whose key has no limit. T3 reads the key
from `OPENROUTER_API_KEY` in the provider's environment variables, or from OpenCode's or Pi's own
login.

## Connect a CLIProxyAPI hub

Open **Settings → Providers → Usage sources → Add source → CLIProxyAPI hub** (**Add usage source** on mobile), choose the environment, and enter the hub URL and management key. Pools Codex, Claude, and Grok accounts under **Usage → Limits** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

If Claude threads run through the hub, also [set it up to keep Claude's prompt cache](./providers-claude.md#openrouter-and-local-routers).

## Connect an HTTP quota source

Open **Settings → Providers → Usage sources → Add source → HTTP quota source** (**Add usage source** on mobile) with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.
