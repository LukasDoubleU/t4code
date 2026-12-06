# Usage and limits

Open **Usage** from the sidebar or the command palette, or press `mod+u` on web and
desktop when the terminal is not focused. Press it again to close Usage. Customize **Usage: Toggle** in
**Settings → Keybindings**.

On mobile, choose **Usage** in the workspace navigation.

## Understand your usage

**Usage** combines Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, Muse Code, and Cursor history
from your connected environments. It shows token use, cache savings, model breakdowns, and estimated API-equivalent
cost, split by token type and by speed. These estimates are not your subscription bill.
**Premium** is what Fast and Ultrafast requests cost above standard rates. Cost that cannot be
split, such as a provider-reported cost for a model without public rates, shows as **Other**.
Select a model under **Breakdown** to see its trend, cache hit rate, and cost per million tokens.

Totals depend on the history available on each server. Grok turns without a saved completed-turn
record are missing from the totals.
Text generation (thread titles, commit messages, PR text, branch names and review guides) is not in
the totals for Codex or Claude Code 2.0.63 and newer, because those runs save no session history.

The server keeps scanned usage history for 92 days by default. Claude Code deletes its own
transcripts after 30 days, so for older Claude usage this history is the only record left. To keep
it longer, set `usageHistoryRetentionDays` in `<T3 home>/userdata/settings.json` to a number of days
such as `365`, or to `"unlimited"`. Usage views still show at most 90 days. Lowering the value
prunes older history on the next refresh, and raising it again does not bring pruned history back.
While `settings.json` cannot be read, nothing is pruned.

OpenCode reads its SQLite database and older JSON history. Antigravity reads local conversation
databases, including T3-managed profiles. Set `OPENCODE_DATA_DIR` or `ANTIGRAVITY_DATA_DIR` on the
server to read a different data directory; comma-separated paths read multiple directories.

Cursor reads account usage from Cursor's API for the account you signed in with in T3 or set as
`CURSOR_API_KEY`. This includes headless T3 sessions and desktop usage across machines; the same
account counts once across connected environments. T3 does not estimate missing tokens from
conversation text.

Usage includes each configured account's history, including disabled accounts. Custom homes follow
the account's home setting or its `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, or `GROK_HOME` environment
variable. Pi reads `~/.pi/agent/sessions`, or the `sessions` directory under
`PI_CODING_AGENT_DIR`. Set `PI_CODING_AGENT_SESSION_DIR` to read a different session directory.
To include sessions saved through `--session-dir` or Pi's `sessionDir` setting, set this environment
variable to the same directory. Pi includes recorded tool and summary costs under `Tools/summaries`.
Muse Code reads native session history, including child sessions, from the home reported by the
configured Muse CLI. Its environment settings, including `XDG_DATA_HOME`, apply. Models without
known prices still contribute tokens and appear as unpriced; set custom prices to estimate their cost.
Use absolute paths or `~/` paths in the account's environment settings; relative environment paths
depend on each project's working directory and cannot be reliably discovered by Usage. Accounts
sharing a history directory count once.

The server saves its first hostname in `<T3 home>/usage-host-id`, so a recreated container keeps
its usage identity when T3 home is persisted. Set `T3CODE_HOST_ID` to choose the identity
explicitly.

When your app and server support different providers, usage totals may cover only the providers
your app understands. Update the app to include newly supported providers.

On web and desktop, use the environment dropdown to filter costs, tokens, and limits. All
environments are selected by default. The dropdown shows which environments are still scanning;
results appear as each one responds, and figures still updating are dimmed. Cursor shows its last
saved totals first, then updates them when Cursor's API responds.

If recent work is missing or a new model shows no cost, refresh to rescan session history and
update model pricing.

## Set custom model prices

On web or desktop, open the environment dropdown on **Usage**, then choose **Model prices** to add,
edit, or reset a model's estimated price. **Apply to** starts with your current Usage filter;
choose all environments or select individual destinations. Enter the exact model ID and USD
rates per million input and output tokens. You can enter any model ID, including models
without public pricing. When a model on **Usage** has no known price, select it under
**Breakdown** and choose **Set price** to open this table with that model added.

Cache read and cache write rates are optional and use the input rate when blank. Enter `0` for
tokens that are free. Saved prices replace automatic pricing for all of that environment's
history and are shared with clients connected to it. When environments have different prices,
cells show **Mixed**. Edit rates directly in the table, then choose **Save changes** to apply all
edited rows. Untouched cells keep each environment's rate. Select one environment to inspect its
prices. **Reset to automatic** marks a model's override for removal when you save; you can undo
it before saving.

To count one model as another, such as a preview model under its released name, enter the target
model ID under **Map to**. The mapped model no longer appears on **Usage**: its tokens and cost
move to the target model and use the target's price. Clear **Map to** or reset the row to show
the model on its own again.

Each destination reports whether the change saved. Offline or unavailable environments are
marked **Not saved**. Reconnect them and choose **Retry failed saves** to finish the same change
without writing again to environments that already saved. Changes are not queued after you close
the dialog.

## Show only some models

To count only some models, or to leave some out, add `usageModelFilter` to the server's
`settings.json` in its `userdata` directory, such as `~/.t3/userdata/settings.json`:

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

`include` keeps only the listed models and `exclude` leaves the listed models out. `provider` is
one of `claude`, `codex`, `cursor`, `grok`, `opencode`, `antigravity`, `pi`, or `muse`; omit it
to match a model ID from any provider. Use the model ID that Usage shows without **Map to**, such
as a provider-prefixed ID for Pi. Filters apply before **Map to**, so a model you leave out is not
counted under its mapped name. Usage applies each environment's own filter. Remove the setting to
show every model again.

If the setting is invalid, Usage ignores it and shows every model, and the next save of any other
setting removes it from `settings.json`.

## Track subscription limits

**Usage → Limits** pools every subscription account it can see per provider, so with several Codex
or Claude accounts across your enabled environments and hubs you read one number per window rather than a
list. Each window card shows how much of the pool is left and a bar with one segment per account,
kept in the same column across windows. Accounts are ordered by their next 5-hour refill, soonest
first. For an account with no weekly quota left, this is when its session becomes usable again.
The first available window is used when no account reports a 5-hour limit. A gap means the
account does not report that window. When the provider reports reset times, the card also says
when the next reset lands and how much it hands back. The hatched
part of a segment is what that reset restores. Tap a segment or account row for the account's plan,
where it is signed in, and its reset time. On web, you can hover too. Codex and Claude accounts
with banked reset credits show a ticket count and the **Use reset** action in the account details.
Claude resets are not available when the server runs on macOS, where Claude keeps its login in the
Keychain. On narrow screens, numbered rows below
the bar show each account's quota, countdown, and credits. Tap a row to open its details.

The same account signed in on more than one environment, or reported by a hub as well, counts once.
Filter with the environment dropdown to see what a single machine has.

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
that did not finish; see [separate accounts](./providers-claude.md#separate-accounts-or-configurations).
This also covers turns that agents and scheduled tasks start, and each environment uses its own
accounts. Delegated tasks stop as before, so the agent that started one can choose how to go on.
To keep a thread on its account, open its menu, choose **At the usage limit**, and pick **Stay on
this account**.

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

When a Claude or Codex account has no overall weekly quota left, its pooled session contribution
shows 0% left. The next refill depends on both reset times: an exhausted session must also reset,
and a partly spent session may only regain its unused portion when the week resets. Missing or
stale reset times have no refill estimate; refresh Limits for a new reading. Claude's
model-specific weekly allowances keep their reported values.

Opening Limits checks the selected connected environments automatically. Each client waits at
least five minutes between automatic checks of an environment, including after a failed check.
If a window still looks stale, refresh Limits to re-check every provider and hub.

Pick `/usage-limits` from the composer's command menu, or send it as a message, to check the
current model's limits without leaving the conversation. The result opens above the composer and
closes when you dismiss it or send your next message. It uses the same snapshot as **Usage → Limits**, so it does not run the agent or refresh
anything. The command is offered only for providers that appear under **Usage → Limits**.

To keep them in view on web and desktop, turn on **Usage limits** in **Settings → Appearance → Thread details**, or right-click the thread details card.
The bottom of the thread details card then shows how much is left in each limit window of the
current provider account. Some windows, such as a weekly Opus limit, count only one model. Hover a
row to see when it resets and your pace. Turn on **Context window** to also show the thread's
context use against the model's limit. A tick on the bar marks where the provider compacts
automatically, when it reports that point.

OpenCode Go reports its session, weekly, and monthly allowance when OpenCode runs locally in
the environment. T3 cannot report limits for external OpenCode servers because their credentials
belong to the remote server. Limits need an OpenCode Go API key, or an OpenCode Console connected
in OpenCode with an API key. A Console browser sign-in alone does not report them. You can also add
your Go API key as `OPENCODE_API_KEY` in the OpenCode instance's **Environment variables**, then
refresh provider status. Cursor reports
its monthly allowance, including separate Auto and API usage, for `CURSOR_AUTH_TOKEN` when it is set,
otherwise for the account you signed in with in T3 or set as `CURSOR_API_KEY`.
Sign-in and API keys report limits only with Cursor's default API endpoint. If you configure a custom
Cursor endpoint, use an explicit `CURSOR_AUTH_TOKEN` for limits.

Grok reports the remaining subscription allowance and reset time for its current billing period
after signing in with `grok login`. Explicit `XAI_API_KEY` connections and custom authentication
or endpoint configurations do not report subscription limits.

Muse Code reports its session and weekly windows and its tier once the Muse CLI has run in a thread.
Until then it shows no limits. Readings are not kept across a server restart.

API-key accounts may not report subscription limits. This also applies to Claude connections
using a proxy through `ANTHROPIC_AUTH_TOKEN`.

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

To see pooled accounts, open **Settings → Providers → Usage providers → Add hub**. Choose the
environment that will connect to the hub and enter its URL and management key.

The hub's Codex, Claude, xAI (shown as Grok) and Antigravity accounts appear under **Usage → Limits**;
accounts for other providers are not read. Codex accounts show banked reset credits; select an
account and choose **Use reset** to redeem one. No hub plugin is required.

This connection supplies usage information; configure
the provider separately to send agent requests through the hub. A thread uses the hub's limits and
reset times only when its provider's endpoint has the same address as the hub, for example
`http://127.0.0.1:8317` for both. Remove the hub from the same settings section when you no longer
need it.

## Connect an HTTP quota source

In **Settings → Providers → Usage providers → Add HTTP source**, choose the environment that can
reach your quota server and enter the full endpoint URL. If the endpoint requires authentication,
supply a bearer token. The selected T3 environment sends a read-only GET with
`Accept: application/json` and shows the result in **Usage → Limits**.

Return JSON in this format, with stable IDs for accounts and their windows.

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

Set `kind` to `session`, `weekly`, `monthly`, or `other`. Use a percentage from 0 to 100 and
omit `resetsAt` when the reset time is unknown. Your quota server handles the upstream provider
credentials and APIs. Set the optional `providerInstanceId` to the exact instance ID configured for that environment
in **Settings → Providers**. The account’s quota windows then appear in the
thread details usage card on web and desktop when that instance is selected. Accounts without
a binding still appear in **Usage → Limits**.

## Subscription usage widget

Add **Subscription usage** from your iOS or Android widget gallery to see remaining Codex and
Claude quotas. Tap it to open **Usage → Limits**; on Android this works while T3 is running in
the background, otherwise open the app from the launcher. On iOS, use **Edit Widget** to choose
Session, Weekly, or both for each provider. Reopen T3 to refresh expired readings.

## Keyboard shortcuts

On web and desktop, open Usage from the command palette. While on Usage,
press `C`, `T`, or `L` for Cost, Tokens, or Limits while not typing in a field.
Use `Ctrl+Shift+1/2/3/4` (`Cmd+Shift+1/2/3/4` on macOS) for the past
24 hours, 7 days, 30 days, or 90 days. Period shortcuts do nothing on Limits.
Press `Escape` to return to the previous page. Customize these shortcuts in
**Settings → Keybindings**.
