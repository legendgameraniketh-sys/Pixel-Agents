// Central configuration. Every value can be overridden with an environment variable.
const os = require('os');
const path = require('path');

const num = (v, d) => (v !== undefined && v !== '' && !isNaN(+v) ? +v : d);

const appDir = path.join(__dirname, '..');
const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

module.exports = {
  host: process.env.HOST || '127.0.0.1',
  port: num(process.env.PORT, 3100),

  // Number of desks = how many agents can work at the same time (up to 6 are drawn).
  desks: num(process.env.DESKS, 4),

  // After a task the agent stays at the desk, ready for your next message. If you don't send
  // one for this long, they get up and take a short break on the sofa.
  idleAtDeskMs: num(process.env.IDLE_SECONDS, 90) * 1000,
  // How long that break lasts.
  restMs: num(process.env.REST_SECONDS, 8) * 1000,

  appDir,
  // Every agent works in this shared projects folder (created if missing). Each new project
  // gets its own subfolder inside it.
  defaultCwd: process.env.DEFAULT_CWD || path.join(appDir, 'projects'),
  // Tell agents to make one subfolder per project (set PROJECT_FOLDERS=0 to turn off).
  projectFolders: process.env.PROJECT_FOLDERS !== '0',
  projectRule: 'Workspace rule: your working directory is the shared projects folder. ' +
    'When asked to create a new project, app, site or tool, first create a new subfolder here named after it ' +
    '(short, lowercase, words joined with hyphens), then create every file of that project inside that subfolder. ' +
    'For follow-up work on an existing project, work inside its subfolder. ' +
    'Never put project files directly in the projects folder itself, and never write outside it. ' +
    'Exception: if your working directory already is a shared project folder (it contains PROGRESS.md), work directly in it.',
  // Agents that belong to a shared project (several AIs on one folder) get this instead.
  teamRule: name => `Team project rule: you are one of several AI agents (Claude, ChatGPT, Gemini, Copilot) working together on the project "${name}" in your working directory. ` +
    'Work directly in this folder, do not create a new project folder. Before you start, read PROGRESS.md to see what is done and what is next. ' +
    'When you finish (or have to stop), update PROGRESS.md: what you did, what is left to do, the important files, and notes for the next agent. Keep it short. ' +
    'Never write outside this folder.',
  // Order in which AIs take over a shared project when one runs out of usage.
  defaultOrder: ['claude', 'chatgpt', 'gemini', 'copilot'],
  // How long an AI is skipped after a limit error when it doesn't say when it resets.
  limitFallbackMs: num(process.env.LIMIT_RETRY_MINUTES, 60) * 60 * 1000,

  // Defaults for newly hired agents.
  defaultPermissionMode: process.env.PERMISSION_MODE || 'acceptEdits',
  // The order is the order the mode button cycles through.
  permissionModes: ['acceptEdits', 'auto', 'plan', 'bypassPermissions'],

  // Model for new agents. Sonnet and Haiku use your plan's limits more slowly than Opus.
  defaultModel: process.env.MODEL || 'sonnet',
  models: ['sonnet', 'haiku', 'opus'],

  // Setup sent with every request (measured with /context):
  //   mini  ~3.5k tokens: short system prompt + Bash/Read/Edit/Write
  //   light ~7.8k tokens: Claude Code's own system prompt + 6 core tools, no connectors/skills
  //   full  ~36k tokens : everything (connectors, skills, all tools)
  setups: ['mini', 'light', 'full'],
  defaultSetup: ['mini', 'light', 'full'].includes(process.env.SETUP) ? process.env.SETUP : process.env.LIGHT_MODE === '0' ? 'full' : 'mini',
  lightTools: process.env.LIGHT_TOOLS || 'Bash,Read,Edit,Write,Glob,Grep',
  miniTools: process.env.MINI_TOOLS || 'Bash,Read,Edit,Write',
  // How much the model thinks before answering. Thinking counts as output tokens, the costly kind.
  efforts: ['low', 'medium', 'high'],
  defaultEffort: ['low', 'medium', 'high'].includes(process.env.EFFORT) ? process.env.EFFORT : 'low',

  // Explicit path to the claude binary (otherwise auto-detected).
  claudeBin: process.env.CLAUDE_BIN || '',

  // By default runs only use your Claude subscription login. If Claude Code would use an
  // API key (which bills API credits), the run is stopped. Set ALLOW_API_KEY=1 to permit it.
  allowApiKey: process.env.ALLOW_API_KEY === '1',

  // Agents and their chats are saved here so they survive a restart.
  dataFile: process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'agents.json'),

  // Optional: also show Claude Code sessions you run yourself (terminal / VS Code).
  watchSessions: process.env.WATCH_SESSIONS === '1',
  projectsDir: path.join(claudeHome, 'projects'),
  activeWindowMs: num(process.env.ACTIVE_MINUTES, 10) * 60 * 1000,
  waitingAfterMs: num(process.env.WAITING_SECONDS, 8) * 1000,
};
