<p align="center"><img src="assets/prod/t4/icon.svg" width="96" alt="T4 Code icon"></p>

# T4 Code

T4 Code is a personal fork of [T3 Code](https://github.com/pingdotgg/t3code), the open-source GUI for Claude Code, Codex and other coding agents. It is built for running many agents across several machines and subscriptions: threads that reach across machines, an app that keeps running in the tray, a sidebar made for long-lived threads, and a hint which account to use next.

It is based on upstream `v0.1.18` and follows upstream releases. Releases have Windows builds and a headless server for Linux.

> [!NOTE]
> T4 Code is not affiliated with T3 Tools or the T3 Code team. Please don't report its problems upstream.

## What's different from T3 Code

**Across machines**

- **Tasks on a linked machine.** A task delegated to a linked machine shows as a row under the thread that started it, and can message that thread to report progress or ask for input. [Link another environment](./docs/user/remote-access.md#link-another-environment)
- **Copy keybindings.** **Settings → Keybindings → Copy from a linked machine** shows what differs, then copies that machine's keybindings here.
- **Find threads by name.** Agents find pinned threads across projects and linked machines, and resolve a bare thread ID on whichever machine has it. **Copy thread ID** is in the thread menu and the command palette.

**Long-lived threads**

- **Experts.** Pinned threads form a collapsible Experts section that gathers them from every connected machine, one line per expert with the details on hover. The threads an expert's agent starts nest under it as its topics, and **Start new topic** in its menu starts one yourself without interrupting it. Work an expert does on its own stays quiet, and an expert that needs you shows **Needs you** with its reason. [Experts](./docs/user/thread-sidebar.md#experts-pin-and-reorder-threads)
- **Experts feed.** One list with every expert's latest replies, labeled with expert, machine and status, and a **Reply** that sends into that expert's own thread. [Experts feed](./docs/user/thread-sidebar.md#follow-every-expert-in-one-feed)
- **Memory for pinned threads.** A pinned thread keeps a memory file that its agent reads after every compaction and keeps current. A brain icon on the expert's row shows it; **Open memory** opens the file. [Keep a memory](./docs/user/thread-sidebar.md#keep-a-memory-for-a-pinned-thread)
- **Thread icons.** Give a thread its own emoji or icon instead of its project's with **Change icon…** in its menu; agents can set one too. [Give a thread its own icon](./docs/user/thread-sidebar.md#give-a-thread-its-own-icon)
- **Background section.** Threads that agents start on their own wait there and come forward only while they need you: a question, an approval or a failed run. The **Status** sort puts the same things first. [Keep agents' threads in the background](./docs/user/thread-sidebar.md#keep-agents-threads-in-the-background)
- **Quiet agent turns.** A turn that another agent started doesn't notify you when it finishes; its questions, approvals and failures still do. An agent waiting on another thread wakes as soon as a message for it arrives.
- **Sidebar.** Group threads by project, sort by last message, both in one menu; compact cards; the Background and Settled shelves stay at the bottom. [Sort and group threads](./docs/user/thread-sidebar.md#sort-and-group-threads)

**Several accounts**

- **Use next.** **Usage → Limits** ranks your Claude and Codex accounts by the room they have left, and new threads start on the recommended one. Agents see the same ranking in `orchestrator_capabilities`. [Use the next account](./docs/user/usage.md#use-the-next-account)
- **Failover at the usage limit.** A turn that stops on an account's limit continues once on the recommended account, with the same model and options, even with no app open. **More → At the usage limit** in the thread's header menu keeps a thread on its account. [Use the next account](./docs/user/usage.md#use-the-next-account)
- **Banked resets.** **Use banked resets automatically** lets a Claude account spend a banked reset when it hits its limit and no other account is ready, and lets agents see and redeem its resets. [Use the next account](./docs/user/usage.md#use-the-next-account)
- **One model list.** **Same models for all Claude providers** in **Settings → Providers** keeps shown models, their order and favorites the same for all accounts of a provider, on one machine or on all connected ones. [Use one model list](./docs/user/providers-claude.md#use-one-model-list)

**Chat**

- Every message shows its time, relative by default (`Worked for 26s · 10m ago`). A reply longer than the screen shows it at its end too.
- **Readable citations.** Cite a passage of a reply and comment on it: the agent receives the quote in place with your comment after it, and your sent message shows the quote. [Quote an assistant response](./docs/user/composer.md#quote-an-assistant-response)
- **Reactions.** React 👍 to a reply, or 👍 or 👎 to a passage you select in it, without starting a turn; the agent learns it with your next message. **Go ahead** approves the reply or the passage and starts a turn. [React to a response](./docs/user/composer.md#react-to-a-response)
- **Reply to an earlier reply.** **Reply** beside **Go ahead** makes your message an answer to that reply, even after newer turns; the agent gets its time and first line, not the reply again. [React to a response](./docs/user/composer.md#react-to-a-response)
- **Catch up.** A **Since your last visit** line marks what is new, **My last message** above the composer scrolls back to what you last wrote, and **Catch me up** writes a short brief (what needs you, what happened, what's next) without starting a turn, on web and mobile. [Catch up on a thread](./docs/user/thread-sidebar.md#catch-up-on-a-thread)
- In long threads the minimap beside the chat groups turns that agents and scheduled tasks started, so its marks stay readable and easy to hit. Your own messages keep a mark each; hovering a group shows its first and last message.
- A message from an agent on a linked machine folds into one line that names the sending thread and its machine. [Link another environment](./docs/user/remote-access.md#link-another-environment)
- <kbd>Ctrl</kbd>+<kbd>N</kbd> opens a new thread dialog: machine, then project, folder or clone. The command palette's **New thread in…** lists pinned projects first, then by name. [The new thread dialog](./docs/user/thread-sidebar.md#the-new-thread-dialog)
- Classic emoticons like `:D` show as emoji; the message itself keeps what you typed.
- Typing `:` and two letters in the composer suggests emoji by shortcode, those you pick most often first; a closed `:shortcode:` turns into its emoji.
- A long code block keeps its copy, wrap and run buttons in view while you scroll through it.

**Windows desktop**

- Keeps running in the tray when the window closes, unless you turn that off in **Settings → Labs**; **Quit** in the tray menu stops it.
- Its own name and icon, and Catppuccin (Mocha and Latte, Rosewater accent) as the default theme.
- Updates come from this repository's releases, on a single track: there is no Nightly to switch to, and a switch another T3 Code app starts is refused.

## Install

> [!WARNING]
> T4 Code replaces T3 Code on a machine. It uses the same data folder (`~/.t3`), so your threads, settings and T3 Connect sign-in carry over, and the two can't run side by side. The builds are unsigned.

1. Install and sign in to at least one agent CLI, for example [Claude Code](https://claude.com/product/claude-code) (`claude auth login`) or [Codex](https://developers.openai.com/codex/cli) (`codex login`). See [Install and first run](./docs/user/install.md).
2. Download `T3-Code-<version>-x64.exe` from the [latest release](https://github.com/LukasDoubleU/t4code/releases/latest) and run it. Windows SmartScreen may warn first, because the installer is unsigned. The installer and the program folder keep T3 Code's names, so existing shortcuts and updates carry over.

   T4 Code has its own entry in Windows' installed apps, so winget and other package managers can't mistake it for T3 Code and install T3 Code over it. Builds up to `0.1.7-t4.1` used T3 Code's entry; installing a newer one over them, or over T3 Code, moves that install to T4 Code's entry in place, with its folder, shortcuts, taskbar pins and data.

3. Later versions arrive through the app's update check.

From a clone, `pwsh -File scripts/t4/install-t4.ps1` does the same in one step: it checks the download against `SHA256SUMS`, quits the app, backs up your data and installs. Each release also has the `t3` command-line tool as `t3-<version>-win32-x64.zip`.

Versions read `0.1.19-t4.N`: the upstream patch after the base, plus the fork's build number.

### Linux server

Each release also has the server for Linux x64, `t3-<version>-linux-x64.tar.gz`, to run headless on a machine that keeps threads running while the desktop app connects to it. `scripts/t4/install-t4.sh` installs and updates it for the current user; [`scripts/t4/README.md`](./scripts/t4/README.md#linux-server-install-t4sh) covers the background service and pairing.

### Back to T3 Code

Install the official release T4 Code is based on, or a later one, over T4 Code: everything stays, since T4 Code's database migrations are upstream's. From `v0.1.17` on, a build refuses a database that a newer release has migrated. Rehearse the switch first; [`scripts/t4/README.md`](./scripts/t4/README.md) explains how. Official releases before `v0.1.4` can't read the linked environments T4 Code stores.

On Windows, T4 Code's entry in the installed apps stays behind and points at the folder T3 Code now uses. Remove it in PowerShell:

```powershell
Remove-Item -Recurse 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\49d6d89a-2f1e-4a32-85a7-795b034c6b7c', 'HKCU:\Software\49d6d89a-2f1e-4a32-85a7-795b034c6b7c'
```

## Following upstream

T4 Code merges each upstream release rather than rebasing, and drops a change once upstream ships it. Until then it carries these upstream pull requests; all but the first are fixes picked from upstream's `main` after `v0.1.18`:

| Change                                                                          | Upstream |
| ------------------------------------------------------------------------------- | -------- |
| Sort threads by last message                                                    | `#22032` |
| An unreadable thread row no longer keeps the server from starting               | `#65251` |
| A stored row with damaged JSON no longer stops startup recovery                 | `#67506` |
| Saving works again after the SQLite writer thread stops                         | `#66908` |
| A missing-credits error no longer snoozes the thread or blocks other models     | `#61707` |
| Delegated results are kept while background work blocks the parent              | `#66328` |
| A parent agent no longer misses a finished task after a failed steer            | `#66800` |
| Delegated threads stay open until Claude answers a finished command             | `#67849` |
| An interrupted `/compact` is retried and queued messages go out after a restart | `#67005` |
| Scrolling to the end of a long thread no longer crashes                         | `#67181` |

Linked environments (`#16653` and its stack), project folders (`#21039`) and the fixes T4 Code picked from upstream's `main` shipped in `v0.1.4`, and the Antigravity and resume fixes it carried from `main` (`#39822`, `#40154`, `#40764`) shipped in `v0.1.12`, so T4 Code now uses upstream's code for them. Since `v0.1.16` upstream keeps linked environments on, so T4 Code no longer changes their default. Since `v0.1.17` upstream updates provider CLIs by itself, so T4 Code uses that instead of its own and only turns it on by default. The same goes for the tray since `v0.1.18`, which replaces the closed `#19176` T4 Code carried.

Everything else is a fork patch, tracked in this repository's issues. A daily workflow comments on the upkeep issue (#13) when upstream publishes a release or a carried pull request changes state.

## Documentation

The docs in [docs/](./docs) are upstream's, with the fork's features added.

- [FAQ](./docs/user/faq.md)
- [Install and first run](./docs/user/install.md)
- [Working with threads](./docs/user/thread-sidebar.md)
- [Usage and limits](./docs/user/usage.md)
- [Remote access and linked environments](./docs/user/remote-access.md)
- [Connect Claude Code, Codex and other agents over MCP](./docs/user/outside-agents.md)
- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Appearance](./docs/user/appearance.md)
- [Updating](./docs/user/updating.md)
- Multiple accounts: [Claude](./docs/user/providers-claude.md) · [Codex](./docs/user/providers-codex.md)
- [Fork scripts: install, rehearse a switch, undo the fork's migrations](./scripts/t4/README.md)

## Build from source

Install [Vite+](https://viteplus.dev/guide/) for the `vp` command, then run `vp i` and `vp run dev`. Start reading at [docs/internals/01_architecture.md](./docs/internals/01_architecture.md). Releases are built by `.github/workflows/t4-release.yml` from a `t4-v*` tag.

This fork follows its owner's needs and doesn't take contributions. For T3 Code itself, see upstream.

## License

MIT, like T3 Code. See [LICENSE](./LICENSE).
