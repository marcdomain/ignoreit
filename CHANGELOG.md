# Change Log

All notable changes to the `ignoreit` extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

- Current release of ignoreit extension

## [7.10.10]

- **Secrets hide while you share your screen on Windows and Linux too.** On Windows, ignoreit reads which apps are capturing the screen from the registry, and the status bar tooltip names the app. On Linux it looks for a screen stream in PipeWire, which desktops on Wayland use. X11 has no sign of a share, so there click **Secrets hidden** yourself or leave hiding on, the default
- As on macOS, a recording hides values too, and sharing only a browser tab doesn't. Turn it off with **Additional features › followScreenSharing**
- If the app crashes during a share on Windows, values come back by themselves
- Updated a development tool with a known vulnerability (minimatch, GHSA-p9q2-3w37-w9wr). It was never part of the extension

## [7.10.9]

- **Secrets hide while you share your screen in any app, on macOS:** WhatsApp, Teams, Meet, Slack and others, not only Zoom. ignoreit asks macOS once a second whether an app is capturing the screen, a yes or no, and never reads the screen. Values also hide during a screen recording, because macOS doesn't tell the two apart. Click **Secrets hidden** to show them anyway
- The Zoom check stays as a backup. Turn both off with **Additional features › followScreenSharing**

## [7.10.8]

- **Container image for GitLab, Bitbucket and other CI systems:** `ghcr.io/marcdomain/ignoreit:7`, for Intel and ARM. Run `ignoreit check` in it. `:7` has the newest checks, and an exact version, such as `:7.10.8`, stays the same
- The check says what is wrong when Git is missing, the folder doesn't exist, or Git refuses to read a project, such as one that belongs to another user. Before, all of these said "not inside a Git repository"
- The extension itself is unchanged

## [7.10.7]

**Finds more secrets**

- **More keys:** SendGrid, Slack and Discord webhooks, Slack app tokens, Stripe webhook secrets, Twilio, Hugging Face, PyPI, DigitalOcean, Docker Hub, Shopify, Vault, Terraform Cloud, Atlassian, Linear, Groq, xAI, Databricks, Supabase, Grafana, Telegram, Azure storage, AWS secret keys, older OpenAI keys and more GitLab tokens
- **Database URLs with a password**, such as `postgres://admin:…@db.example.org/app`. Databases on your computer or in a Compose network, and placeholders, are left out
- **Passwords without quotes** in YAML, `.properties`, INI, TOML, `*.env` and Dockerfiles. Encrypted values (SealedSecret, SOPS) are left out
- Known keys are found on very long lines too, such as one-line JSON
- Git history is read once more with the new checks

**Commit guard and CI**

- **The commit guard updates itself.** It kept the checks of the version that turned it on. It now gets the newest ones when VS Code opens the project
- **Share "Not a secret" with your team:** **Share with team** saves the choice in `.ignoreit.json`, as a hash and never the value. The commit guard and the CI check read it
- **The CI check fails on everything the new checks find**, so a build that passed may now fail on a secret that was missed before. Replace the key, or mark it: `ignoreit:allow` on the line, **Not a secret** shared with the team, or `ignoreit.secretAllow`
- The commit guard blocks the new key formats. It only mentions a guess, such as an unquoted password or a database URL
- **Stop a pull request excusing its own secrets:** `exceptions-from: target` in GitHub Actions reads `ignoreit.secretAllow` and `.ignoreit.json` from the branch it goes to
- **Version tags:** use `marcdomain/ignoreit@v7` in GitHub Actions for the newest checks, or an exact version, such as `@v7.10.7`, to update when you choose. To stay on 7.10.6, use `@7d7229201552755c0d22175c54902ec44707c0c0`

**Also**

- `ignoreit.clearClipboardAfter`: set it to `30` to clear a secret you copied with ignoreit after 30 seconds, unless you copied something else since. Off by default
- Checks for a Zoom share less often while you're not in a meeting: every 5 seconds instead of 2

## [7.10.6]

- **Website:** the Marketplace page, the README and **Read the guide** now link to [marcdomain.dev](https://marcdomain.dev)

## [7.10.5]

- **Zoom:** secrets hide only while you share your screen. 7.10.4 also hid them during meetings without a share, because Zoom's helper runs for the whole meeting. ignoreit now also checks for Zoom's sharing border and toolbar (window owner and layer only, never titles or contents). macOS only: Windows detection is off until it can be checked the same way

## [7.10.4]

- **Hide secrets while you share in Zoom:** values hide when a Zoom screen share starts and come back when it stops, on macOS and Windows. ignoreit checks every 2 seconds whether Zoom's sharing helper (`CptHost`) is running; it reads process names only. Not in remote windows. Off with **Additional features › followScreenSharing**
- **Kubernetes Secrets:** every value under `data:` and `stringData:` in a `kind: Secret` file shows as dots. Keys inside base64 values are found and flagged, and the commit guard blocks them
- **Allow here:** a button and quick fix for a file meant to hold secrets. It adds the file to `ignoreit.secretAllow`, so warnings stop, and the values still show as dots. Also in the right-click menu: **Allow secrets in this file**
- **Check in CI:** `uses: marcdomain/ignoreit@master` in GitHub Actions fails a build when a key or a `.env` file would be committed. Values are never printed. `bin/ignoreit.js check --staged` does the same for staged changes
- A 45-second demo at the top of the README; every scene of the full demo recorded again with the current version

## [7.10.3]

- The logo at the top of the Marketplace page shows as an image, not as code

## [7.10.2]

- New demo: installing from the Marketplace, the **Secrets hidden** button, and secrets hiding while you share your screen

## [7.10.1]

- **Hide or show secrets in one click:** a button next to the shield in the status bar. Hiding stays on by default
- **Hide secrets while you share your screen:** a screen recorder writes `~/.ignoreit/sharing.json` (`{ "hide": true, "since": …, "by": …, "pid": … }`) while you share. Values hide, and showing them during the share asks first. When the share ends, everything goes back. Your settings never change. Not in remote windows. Turn it off with **Additional features › followScreenSharing**
- `vscode://marcdomain.ignoreit/secrets?hide=true` and `hide=false` start and end a share the same way
- The status bar shield is just the icon when all is well

## [7.10.0]

**New: keep secrets away from AI tools**

- **AI tools are blocked from your list.** ignoreit finds the AI tools a project uses, from their extension, the editor, or their files (`CLAUDE.md`, `.cursor`, `.clinerules`…), and adds the files on your list to each one's ignore file: `.cursorignore` (Cursor), `.codeiumignore` (Windsurf), `.aiexclude` (Gemini Code Assist), `.geminiignore` (Gemini CLI), `.clineignore` (Cline), `.rooignore` (Roo Code), `.continueignore` (Continue), `.aiderignore` (Aider). Claude Code has no ignore file, so it gets `Read(...)` deny rules in `.claude/settings.json`; other settings there are kept, and a file that isn't valid JSON is left alone. Each change has **Undo**. Click **AI tools** in the panel to add tools ignoreit can't see, such as ones you run in a terminal. Turn off with **Additional features › blockAiAgents**
- **A notification when a key is added at once:** when a paste or an AI agent puts a key in a file, including a file that isn't open, with **Move to .env**, **Show me** and **Not a secret**. Typing doesn't trigger it, and neither do checkouts or builds that change many files. Turn off with **alertNewSecrets**
- **Random-looking strings** with no known key format, such as `x = "Qx7f…"`, are flagged and hidden on screen. Ids, hashes, UUIDs, base64 text, comments, public keys and lock files are left out. **Not a secret** stops flagging one and shows it again. The commit guard, staged-file check and history scan don't use this check, so it can't block a commit. Turn off with **findRandomStrings**
- The protected view's **Open as text** button is now **Open as code**, the same name for every file
- **Choose code files that open with values hidden.** VS Code draws a code file before any extension can hide part of it, so a key shows for a moment when it opens. For a file with a key you'd rather never show, right-click it (in the Explorer, the editor or its tab) › **ignoreit** › **Always open with values hidden**, or use the lightbulb on the key. It then opens in the protected view, even when VS Code restores it at startup. **Open as code** shows the code with colours and the values still as dots; **Show** reveals one. **Stop hiding on open** undoes it. The choice is saved in the project's `.vscode/settings.json` (`workbench.editorAssociations`)
- **Copy without secrets** (right-click in the editor): copies the selection, or the whole file, with every hidden value and key replaced by `<hidden>`
- **A tool for AI agents:** Copilot's agent mode can call **ignoreit: find secrets** (`#ignoreitSecrets`). It returns the file and line of each key, never the value

**New: use the AI model in your editor**

These use the model VS Code already has, such as GitHub Copilot, with no setup. Their buttons show only when there is one. They send names, file paths and the shape of a value, never a value, and every prompt is checked again before it is sent.

- **Ask AI** above a flagged random string, or in the lightbulb: is it a secret? Answers with **Move to .env** or **Not a secret**
- **Describe .env.example with AI:** a short comment above each variable, such as where to get the key, with **Undo**
- **Suggest ignore rules with AI:** for untracked files; each rule shows how many files it matches and why, and you untick what to keep
- **What do I do now?** next to a key in Git history, and after moving a committed key: revoke it, put the new one in `.env`, check for misuse, and whether to rewrite history. Adds your model's steps for that provider when there is one
- **@ignoreit in the chat:** `/scan`, `/gitignore`, `/example`, `/protect`, or ask a question

**Demo**

- Five new scenes: AI tools kept from `.env`, a key written by an AI agent, a hidden random string, Copy without secrets, and a code file that always opens with values hidden
- The `.env` scenes show the renamed **Open as code** button

## [7.9.2]

**New**

- **Protected view for secret files:** `.env`, `.env.*`, `*.env`, `.envrc` and credential files (`credentials`, `.npmrc`, `.pypirc`, `.netrc`, `.pgpass`, `.git-credentials`, `*.tfvars`, `secrets.*`, `*.secret(s)`, `*.properties`, `*.pem`) open in a view where every value shows as dots. VS Code shows it empty until ignoreit is ready, so a value is never drawn, not even when VS Code restores the file at startup. Each value has **Show**, **Copy** and **Edit**; `.env` files also have **Delete** and **Add variable**. **Show all** and **Open as text** are at the top. The view gets a value only when you click for it
- A secret file restored as text from an earlier session, or opened from the command line, moves to the protected view when ignoreit starts
- With **Additional features › hideValues** off, these files open as text. To always open one as text: right-click the tab › **Reopen Editor With…** › **Configure default editor**
- The demo shows the protected view: adding variables to a new `.env`, Show, Copy, Edit, and `.env.example`

**Fixes**

- `.npmrc` auth lines such as `//registry.npmjs.org/:_authToken=…` are hidden. They start with `//`, so they were taken for comments, and a token npm doesn't prefix with `npm_` stayed visible

## [7.9.1]

**Fixes**

- **Show, Copy and Move to .env work with a normal click.** VS Code runs the buttons after a hidden value only on Cmd+click (Ctrl+click on Windows and Linux), so a plain click just moved the cursor. They now appear above the line the cursor is on instead, where a normal click runs them, with more space between them. With `editor.codeLens` turned off, they show when you hover the value
- **Move to .env and How to fix appear as soon as a key is found.** Before, the buttons could show only Show | Copy until you moved the cursor
- **Projects opened through a symlink** (such as `/tmp` on macOS): the fix guide showed a path like `../../tmp/...`, and a key already in a commit could miss its Revoke step
- **Move to .env when the name is already in `.env`:** with the same value, the existing entry is reused. With a different value, the list now says so and lets you click how to go on: use a new name (such as `GITHUB_TOKEN_2`), **Replace** the value in `.env` (asks first, and Undo puts the old value back), or **Open .env** to compare. A different value is never overwritten without asking. In `launch.json`, where the name can't change, the warning has **Replace in .env** and **Open .env** buttons
- **Move to .env in other languages:** Go now gets `import "os"` (inside your import block when there is one). C# uses `System.Environment…` so it needs no `using`. Rust borrows the value, so it still fits where a `&str` was. A key in a constant (`const` in Go, Rust, C#, Dart, `const val` in Kotlin, `static` in Rust) is not moved, since a constant can't read `.env`; the message says to make it a normal variable first. The message after a move names how your language loads `.env`, such as python-dotenv or godotenv
- **Values hide sooner:** ignoreit now starts early in projects with a `.env`, and hides values in a newly opened file on the first event VS Code sends. Opening a file, values can show for one frame (about 20 ms). At startup a restored `.env` can show for about half a second while VS Code starts its extensions, which no extension can avoid
- The demo shows the new buttons

## [7.9.0]

**New**

- **Secrets in GitHub Actions workflows:** flagged with a workflow-specific warning. **How to fix this** opens a guide with buttons to copy the value, open the repository's secrets page and replace the value with `${{ secrets.NAME }}`, plus links to the GitHub Actions for AWS Secrets Manager, Vault, Google Secret Manager, Azure Key Vault, 1Password and Doppler. Names starting with `GITHUB_`, which GitHub refuses, are suggested as `GH_`
- **Secrets in `launch.json`:** a key in a configuration's `env` moves to `.env` in one click, and `envFile` is added so it still loads. Comments and formatting are kept. Undo restores both
- **Secrets in `tasks.json`:** flagged, with a guide to the options
- **Getting-started walkthrough**, opened on install and from **Get started** in the panel and the status bar menu
- **Help** in the panel and the status bar menu: get started, read the guide, or open a GitHub issue to report a problem or suggest a feature, with your versions filled in

**Changes**

- Revoking is suggested only when the key is already in a commit (after a move, and in the guide)
- **Show | Copy | Move to .env sit after the value**, on the line with the cursor, instead of in a hover that covered the line above. Cmd+click (Ctrl+click on Windows and Linux) to use them. The hover is still used when inlay hints are turned off in VS Code
- "Move to .env" offers names to click. Typing your own is still possible
- **Fewer settings:** the 12 on/off settings are now checkboxes in one setting, `ignoreit.additionalFeatures`, so Settings shows 7 instead of 18. The old settings still work, and a project's values combine with yours option by option
- "Share settings with your team" shares only the checks you changed from their defaults, so `.vscode/settings.json` stays short
- The CI runs the tests on Linux, Windows and macOS
- The commit guard message shows the hook path from the project root
- New demo with the workflow guide

## [7.8.2]

**New**

- **Share settings with your team:** saves the settings you pick to `.vscode/settings.json` and recommends ignoreit in `.vscode/extensions.json`. Warns if Git ignores `.vscode`, and can re-include the files
- **`.env.example` drift:** names in `.env` that `.env.example` doesn't list are shown in the panel and in `.env`. Click to add the names, never the values
- Move to `.env` also works in PowerShell, Perl, Lua, R, Elixir, Dart, Makefiles and `.properties` files

**Changes**

- The commit guard works with husky, `core.hooksPath` and existing pre-commit hooks: it runs first and leaves the rest of the hook alone. Turning it off restores the hook. A hook folder outside the project, or a hook that is not a shell script, is still left alone
- The packaging check finds Dockerfiles and `package.json` files in subfolders, and the build contexts in compose files, and checks each from its own folder
- Move to `.env` never writes a value that `.env` readers would change: values with `$` or `\` are always single-quoted, and a value no quoting can keep is refused
- YAML and compose values keep their quotes when moved to `.env`, since `${NAME}` works inside them

## [7.8.1]

**New**

- **Move a secret to `.env`:** a quick fix and a hover button move a hard-coded key to `.env` and use the variable in the code instead, for JavaScript, TypeScript, Python, Ruby, Go, Java, Kotlin, C#, PHP, Rust, YAML and shell. The name is added to `.env.example` if you have one, and `.env` is ignored if it wasn't. One click to undo
- **Staged secrets:** a warning when a staged file contains a possible secret, or a `.env` file is staged, with buttons to unstage it or turn on the commit guard (`ignoreit.checkStaged`)
- **Kept out of builds:** a warning when a file on your list would be packed into a Docker image, an npm package with an `.npmignore`, or a VS Code extension, even though Git ignores it. One click adds it to `.dockerignore`, `.npmignore` or `.vscodeignore` (`ignoreit.checkPackaging`)
- **Show one value:** hover a line with hidden values for **Show this value** and **Copy**. The hover never shows the value. It hides again when the cursor leaves the line
- **Hidden again automatically:** shown values are hidden after 60 seconds or when VS Code loses focus (`ignoreit.hideAgainAfter`, `ignoreit.hideOnBlur`)
- The status bar shield counts every issue, and can be hidden (`ignoreit.statusBar`)

**Changes**

- The quick fix for a flagged key shows with the cursor anywhere on its line, since the key itself is hidden on screen
- New demo with the new features

## [7.8.0]

**New**

- **Safe to screen share:** secret values are hidden on screen, shown as dots: every value in `.env` and credential files (such as `~/.aws/credentials`, `.npmrc`, `.netrc`, `*.tfvars`, `secrets.*`), values named like a secret in config files (`password: …` in YAML, JSON, TOML or INI, even without quotes), passwords in URLs (`postgres://user:password@host`), API keys and private keys. Click the eye button in the editor title, right-click in the editor or use the panel to show them, and again to hide them. On by default (`ignoreit.hideValues`). Choose which credential files are fully hidden with `ignoreit.hideValuesIn`
- **Keep secrets from AI tools:** your ignore list is also kept in `.cursorignore`, `.codeiumignore` and `.aiexclude`, so Cursor, Windsurf and Gemini Code Assist don't read your secrets. A file is only created when a project has something on your list. Choose the files with `ignoreit.aiIgnoreFiles`, or set it to `[]` to turn this off
- **Secrets in Git history:** finds keys in past commits on every branch, even in files that were deleted since. Each one shows the commit that added it, and opens the file as it was then. Runs in the background and only reads new commits after the first check (`ignoreit.scanHistory`). Also available as `ignoreit: Scan Git history for secrets`
- **One-click revoke:** a quick fix and a panel button open the page where you revoke a GitHub, GitLab, AWS, Stripe, Slack, Google, OpenAI, Anthropic or npm key
- **Explorer badges:** `!` on exposed files, `S` on files with possible secrets and a green `✓` on protected files (`ignoreit.explorerBadges`)
- **`.gitignore` rule counts:** above each rule, see what it ignores, what a `!` rule keeps, tracked files it can't protect, and repeated rules with no effect. Click to see the files or stop tracking (`ignoreit.codeLens`)

**Changes**

- Undoing a rule added to another ignore file, such as `.dockerignore`, no longer stops it being added to `.gitignore`
- Every new feature is on by default and can be turned off in Settings

## [7.7.1]

- Your ignore list is now the first ignoreit setting in Settings, with a clearer description. Other settings follow in order of importance
- New demo: from installing ignoreit to every feature, all by clicking
- Development: removed unused build tools and updated eslint, clearing all security alerts in development dependencies. The installed extension is unchanged

## [7.7.0]

**Security**

- Multi-line values and comments in `.env` are no longer copied to `.env.example`. **If you used `updateEnvExample`, check your existing `.env.example` files for leaked values, and replace any secret that was pushed.**
- Update `picomatch` to fix a known vulnerability

**Fixes**

- Newly created files are detected, and projects are scanned when opened
- Settings changes apply without reloading
- Files in subfolders and every project in a multi-root window are scanned
- Rules follow real Git matching. Brace patterns such as `*.{pem,key}` are split into separate rules
- Files you re-included with a `!` rule are left alone

**New**

- ignoreit sidebar panel: exposed files, possible secrets, missing variables, the commit guard and every action, all clickable
- Status bar shield showing whether your files are protected, with a menu of every action
- Warn when Git already tracks a file on your list, with a "Stop tracking" button
- Right-click a file or folder to ignore it, its file type, its folder, or just for yourself
- Undo button after a rule is added
- See which rule ignores a file
- Suggest ignore rules based on the type of project
- Show variables that are in `.env.example` but missing from `.env`
- Underline possible secrets in open files, and scan a whole workspace on demand
- Optional commit guard that blocks commits containing secrets
- Keep other existing ignore files, such as `.dockerignore`, up to date
- Clean up redundant `.gitignore` rules, with a preview
- New logo, icon and demo

**Requirements**

- VS Code 1.57 or later, Git 2.25 or later, and a trusted workspace

## [7.6.2]

- Bump `brace-expansion` (dev dependency, via eslint) to patch a denial-of-service vulnerability (CVE-2026-13149 / GHSA-3jxr-9vmj-r5cp)
