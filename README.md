# Duo
One Mac app for all your Claude and ChatGPT plans, plus local models from LM Studio and Ollama. It runs the official Claude Code and Codex tools, each account in its own sign-in folder.

- `npm start` runs it from source, `scripts/build-app.sh <folder>` builds and signs `Duo.app`.
- `npm test` tests the engine with stand-ins. `npx electron test/window.js shots` clicks through the window. `npx electron test/browser.js shots` drives the built-in browser on a small test site. `npx electron test/pictures.js shots` checks inline pictures, videos and folded steps. `npx electron test/features.js shots` checks chats without a folder, waiting messages, agents, settings and themes. `node test/real-tools.js` and `node test/built-app.js <Duo.app>` check the real tools without using a plan.
- Data: `~/Library/Application Support/Duo` (accounts, chats, settings). Claude accounts share `~/.claude/projects`, `CLAUDE.md`, skills, agents and commands, so any of them can resume a chat in full. ChatGPT accounts get a written handoff.
- Instructions are links to the live `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`, never copies, and are checked before every chat (`prepareDir` in `src/core/tools.js`). Whoever has no file of their own reads the other's. ChatGPT and local models also get the index of what Claude Code remembered about the project.
- Chats without a project work in `chats` in the data folder.

`src/core`: `engine` runs chats, switching, reconnecting and agents; `router` picks the account; `handoff` writes the catch-up; `usage` reads the meters; `local` talks to LM Studio and Ollama; `claude` and `codex` talk to the tools; `accounts` handles sign-in.

Pictures and videos (`src/core/media.js`, `src/ui/media.js`) show inside chats when a step returns or makes one, or a reply names one. Copies of returned pictures are kept in `media/<chat>` in the data folder and go to the Trash with the chat. Nothing is loaded from the web. `src/ui/steps.js` folds steps in a row into one line.

Dictation (`native/dictate.swift`, `src/core/dictation.js`, `src/ui/dictate.js`) runs on this Mac: Apple's recognition shows words live, then Parakeet corrects the passage. `scripts/setup-parakeet.sh` sets up Parakeet and the Kokoro voice and downloads their models; without it Duo uses Apple's alone. Needs macOS 26.

Voice mode (`native/voice.swift`, `src/core/voice.js`, `src/core/spoken.js`, `src/ui/voice.js`) uses the same recognition plus the Kokoro voice in `~/Library/Application Support/Duo/kokoro` (falls back to a Mac voice). `npx electron test/voice.js shots` holds whole spoken conversations with recorded speech.

Agents (`src/ui/agents.js`): one page for Duo's agents and the ones Claude starts itself. Claude's own can outlast a reply; `watch` and `wake` in `engine.js` follow them and show the answer Claude gives when one reports back.

Local models search the web through `src/core/web-server.js`, which asks Exa's public search service (no account; it has a rate limit). Pages can be read without asking only if they came up in a search. Themes and fonts are in `src/ui/look.js` and at the end of `style.css`; sounds are made in `src/ui/sounds.js`.

Browser (`src/browser.js`, `src/core/browser-server.js`, `src/ui/browser.js`): each chat has one page, which its assistant can open, read, click and type in without permission questions, and which the user sees in the Browser panel. Agents do not get it. Pages keep working while out of sight. It has its own sign-ins (`persist:browser`), opens only http and https, blocks downloads and page permissions, and leaves passwords (except on localhost) and file choosers to the user. In plan mode pages can only be opened and read.

Agents on other models: any Claude or ChatGPT chat can hand work to a model by name (`delegate_tasks` in `src/core/helper-server.js`). Saved chats still call them `helpers`. Chats on a local model only do this after the user picks a model under Agents.

Fast mode (per chat, `thread.fast`): the chat's own model splits a job, and Haiku or Luna do the parts, on the account with the most usage left (`quick` in `engine.js`). Six run at once, two when that account is past 80%.

Phone remote (`src/core/remote.js`, `ios/`): off by default, only on this Mac's Tailscale address, paired by a one-time QR code. `node --test test/remote.test.js` and `npx electron test/remote-window.js shots` check it.

iOS simulator (`src/core/simulator.js`, `src/core/simulator-server.js`, `src/ui/simulator.js`, `native/simulator.m`): shows a simulator's live screen in the side panel, where the user and the assistant can both tap and type. Only there when the Mac has Xcode. Apple has no public interface for the screen and touches, so the helper loads the frameworks Xcode's own simulator uses; a new Xcode may need changes in `native/simulator.m`. `npx electron test/simulator.js shots` checks it on a simulator of its own (about a minute). Agents and local models do not get it.

Import from Claude Code (`src/core/claude-history.js`, `src/ui/import.js`): lists the chats saved in `~/.claude/projects` and turns the picked ones into Duo chats. Those files are only read. The first new message resumes a copy (`--fork-session`), so the original never changes; a chat Claude Code cannot resume from its folder gets a written catch-up instead. `npx electron test/import.js shots` checks it, and the microphone menu.

The microphone for dictation is `settings.mic` (right-click the button, or Settings). Voice mode uses the Mac's own choice.
