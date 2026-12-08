# Pixel Agents Office

A pixel-art office where AI coding agents work side by side: **Claude** (Claude Code), **ChatGPT** (Codex CLI), **Gemini** (Antigravity CLI) and **GitHub Copilot**. You hire agents, chat with them, and watch them walk to a desk and build things. Several AIs can share one project, take turns, and take over from each other when one runs out of usage.

Everything runs on your own computer, using your own sign-ins and plans. No API keys and no extra charges.

- The office starts **empty**. Press **+** to add an agent, or **▴** to pick a character.
- Click an agent (or their portrait at the top right) to open their **chat**, a terminal-style window like Claude Code. It shows your messages, their replies, tool calls, red/green diffs and command output.
- When you send a message, the agent **walks to a free desk and sits down. Claude Code starts only once they're seated**. Their **computer screen shows what they're doing**:
  - a code editor while editing files
  - a terminal while running commands
  - a document while reading or searching
  - "thinking" dots in between
- When they're done they **stay at the desk, ready for your next message**. Only after you leave them idle for a while (90 seconds by default) do they take a short break on the sofa (8 seconds), then wander around. If all desks are busy, the next agent **waits at the meeting table** and takes the desk as soon as one is free.
- Each agent keeps **one conversation**: follow-up messages continue it, like a normal Claude Code session. Agents and chats are saved in `data/agents.json`.

No npm install is needed. It uses only Node's standard library.

## Quick start (first time)

1. **Install** [Node.js](https://nodejs.org) 18 or newer and [VS Code](https://code.visualstudio.com).
2. **Unzip** this folder somewhere convenient, for example your Desktop.
3. **Connect at least one AI.** Each one only needs to be installed and signed in once (details in the table under *Other AIs* below):
   - **Claude:** install the *Claude Code* extension in VS Code and sign in with your Claude account.
   - **ChatGPT:** in a terminal run `npm install -g @openai/codex`, then `codex login` and choose **Sign in with ChatGPT**.
   - **Gemini:** install Antigravity CLI from antigravity.google/download, run `agy` once and sign in with Google.
   - **Copilot:** run `npm install -g @github/copilot` (or use the `copilot` command that comes with VS Code), run `copilot` once and type `/login`.
4. **Open the folder in VS Code** (**File → Open Folder…**) and click **Yes, I trust the authors**. The office starts by itself and opens in your browser. If it doesn't: **Terminal → Run Task… → Pixel Agents: start office**.
5. The terminal lists each AI it found. In the office, click **▴**, pick an AI at the top, then a character. Send a first message such as "say hi and list the files here".
6. Optional: click **▣ Projects** to create a team project that several AIs build together.

Everything the agents create is saved in the `projects/` folder.

## Run

```bash
npm start          # starts the server and opens the browser
```

Open the URL printed in the terminal (it has a `?token=`: the token protects the page).

### Open it in VS Code

1. Install [Node.js](https://nodejs.org) 18 or newer.
2. Install the **Claude Code** extension in VS Code and sign in once (VS Code suggests it when you open this folder). The claude CLI works too.
3. Open this folder in VS Code (**File → Open Folder…**) and click **Yes, I trust the authors**.

The office starts by itself in a terminal panel and opens in your browser. If it doesn't, press **Ctrl+Shift+P** → **Tasks: Run Task** → **Pixel Agents: start office**.

The agents use **your own** Claude Code login and plan, the same one the VS Code extension uses. Nothing is shared with whoever sent you this folder.

## Uses your subscriptions, never API credits

- Agents run on your Claude subscription login, so they count against your plan's usage limits and don't cost money.
- The **♥ bars** at the top left show your **5-hour and weekly limit used (%)**. Hover them for the token total. Each finished task shows its tokens in the chat.
- If Claude Code would use an API key (which bills API credits), the run is **stopped**, and `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` are removed from every run. Set `ALLOW_API_KEY=1` only if you actually want to use API credits.

## Other AIs: ChatGPT, Gemini and Copilot

Besides Claude, the office can hire agents that run on other AI coding CLIs. Open the **▴** next to **+**, pick the AI at the top, then a character. Each agent gets a small coloured badge so you can tell them apart, and the chat, screens, desks and breaks work the same.

| AI | CLI it runs on | Install, then sign in once | Billing |
| --- | --- | --- | --- |
| Claude | Claude Code | VS Code extension or `claude` CLI | your Claude plan |
| ChatGPT | Codex CLI | `npm install -g @openai/codex`, run `codex`, choose **Sign in with ChatGPT** | your ChatGPT plan (Plus, Pro…) |
| Gemini | Antigravity CLI (`agy`) | download from antigravity.google, run `agy`, sign in with Google | free weekly quota, or Google AI Pro/Ultra |
| Copilot | GitHub Copilot CLI | `npm install -g @github/copilot` (recommended), or the `copilot` command that comes with VS Code (same account as Copilot in VS Code); run `copilot` once, `/login` | AI credits from your Copilot plan |

Notes:

- **Gemini uses Antigravity CLI, not Gemini CLI.** Since June 18, 2026 Gemini CLI no longer serves free or Google AI Pro/Ultra accounts.
- **API keys are never passed to any agent.** A ChatGPT agent signed in with an API key instead of ChatGPT is stopped, and so is Antigravity set to `"modelProvider": "gemini"`. Start with `ALLOW_API_KEY=1` to allow it.
- **Overages:** Antigravity and Copilot can bill extra credits after your allowance only if you turned that on in your Google / GitHub settings.
- **Copilot's JSON output isn't documented.** The office reads the events Copilot writes in its own session logs; anything unrecognised still shows up as its final answer in plain text.
- **ChatGPT agents on Windows** run inside Codex's Windows sandbox: commands may write only inside the agent's folder, and nothing ever waits for an approval click. Internet access inside the sandbox (npm install, pip…) is off; start the server with `CODEX_NETWORK=1` to allow it.
- **Gemini permissions:** a background Antigravity run can't ask you, so it would refuse every command and end the turn with no reply. In *accept edits* the office therefore passes permission rules for that run only (allow commands, deny deleting and destructive git); your own Antigravity settings are never changed. If something is still refused, the chat says which tool and why.
- **Network hiccups:** if a run fails with a connection error before the agent did anything (Wi-Fi/VPN switching, a firewall or antivirus briefly blocking it), the office retries once after 5 seconds.
- **Copilot permissions:** in *accept edits* it may edit files and run commands, but deleting files (`rm`, `Remove-Item`…) and `git push/reset/clean` are blocked, and Copilot refuses paths outside the agent's folder. *Auto* lets Copilot's own safety judge decide on commands; *plan* is read-only.
- The **Mini/Light setup** button is Claude-only. **Effort** works for Claude, ChatGPT and Gemini.
- The "one subfolder per project" rule reaches the other AIs through `projects/AGENTS.md`, which they read automatically.

## Team projects: several AIs on one project

Press **▣ Projects**, type a name and press **Create**. This makes a folder `projects/<name>/` with two files:

- `PROGRESS.md`: the shared notebook. The agents can't see each other's chats, so each one reads it before starting and updates it when done (what was done, what's next, important files, notes for the next agent).
- `AGENTS.md`: the team rules (work in this folder, read and update PROGRESS.md).

Then put agents in the team. Either press **+ Claude** (or whichever AI is selected under ▴) on the project card, or pick the project in an agent's chat bar (the `▣` dropdown). Joining a project moves the agent to its folder, which starts a new conversation.

- **They take turns.** Only one team member works at a time, so nobody overwrites anyone's files. Others show *Waiting for Ace (same project)* and start as soon as it's their turn.
- **Take-over when an AI runs out of usage.** If a run fails with a usage-limit error (or Claude's plan bar reaches 100%), that AI is marked *out of usage* at the top left, until the time its error mentioned (or `LIMIT_RETRY_MINUTES`, default 60, if it didn't say). The unfinished task, and any message you send to that agent meanwhile, goes to the next AI in the project's **Order** (default Claude → ChatGPT → Gemini → Copilot; click a chip to move it earlier). The next agent gets a short handover note: read PROGRESS.md, look at the files, continue the task. If the project has no agent of that AI yet, one is **hired automatically**. AIs that aren't installed are skipped.
- **When every AI is out of usage**, the work waits and starts by itself when the first one is back. If you know an AI has usage again sooner, click **✕** on its chip.
- An agent that is not in a team project just waits for its own AI to reset.
- Removing a project (✕ on its card) only takes the agents out of the team. The folder and its files stay.

Limit detection reads the error text ("usage limit", "rate limit", "quota exceeded", "429"…), because the exact wording differs per AI and changes over time. Normal answers are never checked, only failed runs.

## Saving tokens

Every message to Claude Code also sends its setup: system prompt, tool descriptions, connectors and skills. On this machine that is about **36k tokens** before your message even starts. Three buttons in the chat status bar keep it small:

| Button | Default | Effect |
| --- | --- | --- |
| `⚡⚡ mini` / `⚡ light` / `● full` | mini | **Mini** (~3.6k tokens): a short system prompt instead of Claude Code's own, plus `Bash, Read, Edit, Write`. **Light** (~7.8k): Claude Code's full instructions plus 6 core tools, without connectors or skills. **Full** (~36k): everything. Changing it starts a new conversation. |
| `◔ low` / `medium` / `high` | low | Effort: how much the model thinks before answering. Thinking counts as output, the costliest kind of token. Low is fine for most tasks. |
| `◆ sonnet` / `haiku` / `opus` | sonnet | Sonnet and Haiku use your plan limits more slowly than Opus. Pick Opus for hard problems. |

The "Done" line shows how many tokens were **re-read from cache**: setup the model has already seen, which is cheaper than new input. Long conversations grow with every message, so start a new one (⟲ or `/clear`) when you switch topics.

Defaults can be changed with `MODEL=opus`, `SETUP=light`, `EFFORT=medium`, `MINI_TOOLS=…` or `LIGHT_TOOLS=Bash,Read,Edit,Write,Glob,Grep,WebFetch`.

## Chat controls

| Key / button | What it does |
| --- | --- |
| Enter / Shift+Enter | Send / new line |
| Shift+Tab or the `⏵⏵` button | Change permission mode: accept edits, auto, plan, bypass |
| Esc | Stop the agent (also cancels its queued messages) |
| `/clear` or ⟲ | Start a new conversation |
| 📁 folder button | Change the agent's working folder (starts a new conversation) |
| ✎ / ⏏ | Rename / dismiss the agent |

**Permission modes:** tasks run headless, so nobody is there to click "allow".

- `accept edits` (default): the agent may edit files and run commands, so it can install packages and run tests. Deleting files (`rm`, `del`, `Remove-Item`…) and `git push/reset/clean` stay blocked. Anything refused is shown in the chat. This works the same for Claude, ChatGPT, Gemini and Copilot.
- `auto`: the auto-mode classifier decides.
- `plan`: read-only.
- `bypass`: allows everything. Use it only in folders you trust the agent with.

## Configuration (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3100` | HTTP port (only listens on 127.0.0.1) |
| `DESKS` | `4` | Desks, which is how many agents can work at the same time (up to 6 are drawn) |
| `IDLE_SECONDS` | `90` | How long a finished agent waits at the desk for your next message before taking a break |
| `REST_SECONDS` | `8` | How long that break on the sofa lasts |
| `DEFAULT_CWD` | `projects/` in this app | Shared folder agents work in. Each new project gets its own subfolder there (also changeable under ⚙ Settings) |
| `PROJECT_FOLDERS` | `1` | `0` stops telling agents to put each project in its own subfolder |
| `LIMIT_RETRY_MINUTES` | `60` | How long an AI is skipped after a usage-limit error that doesn't say when it resets |
| `PERMISSION_MODE` | `acceptEdits` | Default permission mode for new agents |
| `CODEX_BIN`, `AGY_BIN`, `COPILOT_BIN` | auto | Paths to the other AI CLIs (found on PATH otherwise) |
| `CODEX_MODELS`, `AGY_MODELS`, `COPILOT_MODELS` | short lists | Comma-separated models the ◆ button cycles through for that AI (`default` = the CLI's own choice) |
| `CLAUDE_BIN` | auto | Path to `claude` / `claude.exe`. It is found automatically on PATH, in `~/.local/bin`, or inside the VS Code / Cursor extension |
| `ALLOW_API_KEY` | off | `1` allows runs billed to an API key |
| `WATCH_SESSIONS` | off | `1` also shows Claude Code sessions you run yourself (terminal / VS Code) as view-only agents |
| `DATA_FILE` | `data/agents.json` | Where agents and chats are saved |
| `TOKEN` | random | Fixed access token instead of a new one each start |

## How it works

- **server/office.js**: agents, desks, message queues, rest, team projects, take-over, and saving to disk.
- **server/limits.js**: recognises usage-limit errors and when they reset.
- **server/claude.js**: runs `claude -p --output-format stream-json` for each message: `--session-id` the first time, `--resume` after that. It turns the event stream into chat entries and screen activity.
- **server/providers.js** + **server/agents/**: the other AIs (codex.js, agy.js, copilot.js). Each starts its CLI headlessly and translates its events into the same chat entries. **server/runner.js** has the shared parts (finding CLIs, starting them without a shell, removing API keys).
- **server/watcher.js**: optional; reads `~/.claude/projects/**/*.jsonl` to show your own sessions.
- **public/**:
  - `office.js`: map, furniture, pathfinding, computer screens
  - `sprites.js`: characters drawn in code, no image files
  - `app.js`: behaviour, chat, hiring
