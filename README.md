# Duo

![A chat in Duo: Claude Max ran out partway, and ChatGPT Plus carried on](marketing/hero.png)

One Mac app for all your Claude and ChatGPT plans, plus local models from LM Studio and Ollama. It runs the official Claude Code and Codex tools, each account in its own sign-in folder.

- **Keeps going.** When a plan runs out, the next account in your list takes over with the whole conversation.
- **Shows what is left** on every account, and on all of them together.
- **Runs local models** too, and shows how many tokens per second they write.
- **Chat and code**, with agents, a built-in browser, an iOS simulator, dictation, voice and a phone remote.

## Install

[Download Duo for Mac](https://github.com/silasclough/duo/releases/latest/download/Duo.dmg), open it and drag Duo to Applications. It needs a Mac with Apple silicon, and macOS 26 for dictation and voice.

Duo works through the official tools, so install the ones for the plans you have: [Claude Code](https://code.claude.com/docs) for Claude and for local models, [Codex](https://developers.openai.com/codex) for ChatGPT. Then sign in to your accounts inside Duo.

 Duo is an independent project, not made or endorsed by Anthropic or OpenAI.

## License

[GPL-3.0](LICENSE). The sounds in `src/ui/sounds` come from Pixabay and stay under the [Pixabay Content License](https://pixabay.com/service/license-summary/).

## For development

- `npm start` runs it from source, `scripts/build-app.sh <folder>` builds and signs `Duo.app`, `scripts/release.sh <folder>` makes the approved `Duo.dmg`.
- `npm test` tests the engine with stand-ins. `npx electron test/window.js shots` clicks through the window. `npx electron test/browser.js shots` drives the built-in browser on a small test site. `npx electron test/pictures.js shots` checks inline pictures, videos and folded steps. `npx electron test/features.js shots` checks chats without a folder, waiting messages, agents, settings and themes. `node test/real-tools.js` and `node test/built-app.js <Duo.app>` check the real tools without using a plan.
- Data: `~/Library/Application Support/Duo` (accounts, chats, settings). Claude accounts share `~/.claude/projects`, `CLAUDE.md`, skills, agents and commands, so any of them can resume a chat in full. ChatGPT accounts get a written handoff.
- Instructions are links to the live `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`, never copies, and are checked before every chat (`prepareDir` in `src/core/tools.js`). Whoever has no file of their own reads the other's. ChatGPT and local models also get the index of what Claude Code remembered about the project.
- Chats without a project work in `chats` in the data folder.

`src/core`: `engine` runs chats, switching, reconnecting and agents; `router` picks the account; `handoff` writes the catch-up; `usage` reads the meters; `local` talks to LM Studio and Ollama; `claude` and `codex` talk to the tools; `accounts` handles sign-in.

Pictures and videos (`src/core/media.js`, `src/ui/media.js`) show inside chats when a step returns or makes one, or a reply names one. Copies of returned pictures are kept in `media/<chat>` in the data folder and go to the Trash with the chat. Nothing is loaded from the web. `src/ui/steps.js` folds steps in a row into one line.

Dictation (`native/dictate.swift`, `src/core/dictation.js`, `src/ui/dictate.js`) runs on this Mac: Apple's recognition shows words live, then Whisper corrects the passage (`scripts/setup-whisper.sh`), or Parakeet when that is chosen in Settings or Whisper is missing. Voice mode always uses Parakeet, because it is quicker. `scripts/setup-parakeet.sh` sets up Parakeet and the Kokoro voice and downloads their models; without it Duo uses Apple's alone. Needs macOS 26.

Voice mode (`native/voice.swift`, `src/core/voice.js`, `src/core/spoken.js`, `src/ui/voice.js`) uses the same recognition plus the Kokoro voice in `~/Library/Application Support/Duo/kokoro` (falls back to a Mac voice). `npx electron test/voice.js shots` holds whole spoken conversations with recorded speech.

Agents (`src/ui/agents.js`): one page for Duo's agents and the ones Claude starts itself. Claude's own can outlast a reply; `watch` and `wake` in `engine.js` follow them and show the answer Claude gives when one reports back.

Local models load one at a time (`makeRoom` in `src/core/engine.js`): Duo waits until a model it unloads is gone, checks whether the next one fits (`src/core/memory.js`), and if not, unloads models of quiet chats. A chat at work is never cut off, and models Duo did not load are left alone.

Local models search the web through `src/core/web-server.js`, which asks Exa's public search service (no account; it has a rate limit). Pages can be read without asking only if they came up in a search. Themes and fonts are in `src/ui/look.js` and at the end of `style.css`; sounds are in `src/ui/sounds.js` and `src/ui/sounds/`. The opening animation is `src/ui/splash.js`; `npx electron test/splash.js <folder>` checks it and saves a sheet of its frames.

Browser (`src/browser.js`, `src/core/browser-server.js`, `src/ui/browser.js`): each chat has one page, which its assistant can open, read, click and type in without permission questions, and which the user sees in the Browser panel. Agents do not get it. Pages keep working while out of sight. Words typed in its bar are searched for on Google, addresses open. It has its own sign-ins (`persist:browser`), opens only http and https, blocks downloads and page permissions, and leaves passwords (except on localhost) and file choosers to the user. On a page with a login field, the Passwords button, or a right-click in the field, opens the Mac's own Passwords panel there; Duo never sees what it fills in. In plan mode pages can only be opened and read.

Agents on other models: any Claude or ChatGPT chat can hand work to a model by name (`delegate_tasks` in `src/core/helper-server.js`). Saved chats still call them `helpers`. Chats on a local model only do this after the user picks a model for agents under More.

Quick agents (per chat, `thread.fast`, under More): the chat's own model splits a job, and Haiku or Luna do the parts, on the account with the most usage left (`quick` in `engine.js`). Six run at once, two when that account is past 80%.

Phone remote (`src/core/remote.js`, `ios/`): off by default, only on this Mac's Tailscale address, paired by a one-time QR code. `node --test test/remote.test.js` and `npx electron test/remote-window.js shots` check it.

iOS simulator (`src/core/simulator.js`, `src/core/simulator-server.js`, `src/ui/simulator.js`, `native/simulator.m`): shows a simulator's live screen in the side panel, where the user and the assistant can both tap and type. Only there when the Mac has Xcode. Apple has no public interface for the screen and touches, so the helper loads the frameworks Xcode's own simulator uses; a new Xcode may need changes in `native/simulator.m`. `npx electron test/simulator.js shots` checks it on a simulator of its own (about a minute). Agents and local models do not get it.

Import from Claude Code (`src/core/claude-history.js`, `src/ui/import.js`): lists the chats saved in `~/.claude/projects` and turns the picked ones into Duo chats. Those files are only read. The first new message resumes a copy (`--fork-session`), so the original never changes; a chat Claude Code cannot resume from its folder gets a written catch-up instead. `npx electron test/import.js shots` checks it, and the microphone menu.

The sidebar has two tabs (`src/ui/chats.js`): Chat, without a project folder or coding controls, latest first; and Projects. It follows the open chat, and a tab brings back the chat that was open there last. A new chat (`thread.fresh`) is not listed until something is sent. New chats go to the first account in the list that has usage left (`router.js`); a chosen model stays with its company while another account there has room, unless `settings.switchOrder` is `strict`. The model button shows who answers next (`next` in `engine.js`), which is not always what was chosen.

Under a message: who wrote it, Copy, Edit and Try again. The last two go back to that message (`rewind` in `engine.js`) and start new conversations from Duo's own record. The search box looks through every chat (`src/core/search.js`), ⌘F through the open one (`src/ui/find.js`). `npx electron test/basics.js shots` checks all of this.

Every number about usage says what is left, like the bright part of the moons.

Chats in a project: pinned first, then the ones used most lately. `heat` in `store.js` counts the user's messages, each worth half as much after two weeks. Only the top three show, plus any that are open, working, asking or used in Duo today; the rest are behind “Show more”. Clicking a project's name folds it. `npx electron test/chats.js shots` checks it.

Keeping up with Claude Code (`src/core/claude-follow.js`, `settings.follow`): watches `~/.claude/projects`. New chats, and older ones used again, are brought in; imported chats are read again when they grow. A chat carried on in Duo (`sentAt`) is left alone from then on, and so are chats and projects removed from Duo (`skip` in `duo.json`). `node --test test/follow.test.js` checks it.

“Claude app” at the top of a chat (`src/core/claude-app.js`) opens the chat's Claude conversation in the Claude app with `claude --desktop --resume`, which wants a terminal, so it runs under `expect`. It stays the same conversation. Every line in its file says which app wrote it (`entrypoint`), so `claude-follow.js` adds only what was not said through Duo.

Preview: the browser also opens pages from the chat's project folder (`duo-page://<project>/<file>` in `src/browser.js`). Hidden files and `node_modules` are refused, links out of the folder too. The page refreshes when a file changes. Steps that made a page get a Preview button.

Projects are ordered by `settings.projectOrder`: `recent` or `added`.

The microphone for dictation is `settings.mic` (right-click the button, or Settings). Voice mode uses the Mac's own choice.

Graphics are in `marketing/`: `npx electron marketing/screens.js <folder>` takes the app pictures with made-up accounts, and `npx electron marketing/render.js` turns `graphics.html` into the finished images.
