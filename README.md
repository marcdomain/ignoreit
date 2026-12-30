<p align="center">
  <img alt="ignoreit" src="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo-any.png" width="300">
</p>

<p align="center"><b>Keep secrets out of Git, AI tools and screen shares.</b><br>
<a href="https://marketplace.visualstudio.com/items?itemName=marcdomain.ignoreit">Install from the VS Code Marketplace</a> · <a href="https://marcdomain.dev">Website</a> · Free · Windows, macOS, Linux</p>

![ignoreit in VS Code: one click hides or shows secrets, values hide by themselves during a Zoom screen share, and a key inside a Kubernetes Secret is found](https://raw.githubusercontent.com/marcdomain/ignoreit/master/assets/hero.gif)

<p align="center"><a href="https://github.com/marcdomain/ignoreit/blob/master/assets/demo.gif">Watch every feature in the full demo (8 min)</a></p>

## Quick start

1. Install ignoreit.
2. Open a project that uses Git. `.env` and `*.pem` are protected right away.
3. To add files: **Settings** › search **ignoreit** › **Ignoreit: Array** › **Add Item**.

> Set your list once in **User** settings and it applies to every project. To give your team the same settings, click **Share settings with your team** in the ignoreit panel.

## Features

**Keep files out of Git**
* Adds files on your list to `.gitignore` when they appear, and creates `.gitignore` if needed
* Also adds them to `.cursorignore`, `.codeiumignore` and `.aiexclude`, so AI tools don't read them
* Warns when Git already tracks a file on your list, with a button to stop tracking it
* Right-click a file to ignore it, its type or its folder, or to see which rule ignores it
* One click to undo any rule ignoreit adds

**Keep secrets away from AI tools**
* Finds the AI tools a project uses (Claude Code, Cursor, Windsurf, Gemini, Cline, Roo Code, Continue, Aider) and adds your list to each one's ignore file. Claude Code gets `Read(...)` deny rules in `.claude/settings.json`. Click **AI tools** in the panel to add tools you run in a terminal
* Shows a notification when a key appears in a file all at once, from a paste or an AI agent, even in a file that isn't open, with **Move to .env**, **Show me** and **Not a secret**
* **Copy without secrets:** right-click › copies the selection or file with every secret replaced by `<hidden>`, ready to paste into a chat or an issue
* AI agents in Copilot can call **ignoreit: find secrets** to check files. It returns where keys are, never the values

**Use your AI model** (shown when VS Code has one, such as GitHub Copilot; nothing to set up)
* **Ask AI** above a flagged random string: is it a secret? Only the variable name and the value's length and character types are sent
* **Describe .env.example:** adds a comment to each variable, such as where to get the key. Only names are sent
* **Suggest ignore rules with AI** for untracked files. Only file names are sent; you pick what to add
* **What do I do now?** next to a key in Git history: steps to revoke it, check for misuse and clean up, with your model's steps for that provider
* **@ignoreit** in the chat: `/scan`, `/gitignore`, `/example`, `/protect`

**Hide secrets on screen**

* On by default. Click **Secrets hidden** next to the shield in the status bar to show values; click again to hide them
* While your screen is shared or recorded, in **WhatsApp, Zoom or any other app**, values hide automatically, and come back when it stops (macOS, Windows, and Linux on Wayland). Screen recorders can tell ignoreit too. Not in remote windows. Turn this off with `followScreenSharing`
* Scripts can do the same with `vscode://marcdomain.ignoreit/secrets?hide=true` and `hide=false`
* `.env` and credential files (`.npmrc`, `.netrc`, `*.tfvars`, `secrets.*`, `*.pem`…) open in a **protected view**: each value shows as `••••••••` from the first moment, even when VS Code restores the file at startup. Click **Show**, **Copy**, **Edit** or **Delete** next to a value, **Add variable**, **Show all**, or **Open as code** (the code editor, values still as dots)
* In code and config files, secret-named values, URL passwords and API keys show as `••••••••`. Click a line, then click **Show** above it to see that one value
* A code file with a key can open in the protected view too, if you choose: right-click › **ignoreit** › **Always open with values hidden**. The key is never drawn, even at startup. **Open as code** shows the code with colours, the key still as dots. **Stop hiding on open** undoes it
* Shown values hide again when you move on, after 60 seconds, or when VS Code loses focus. **Copy** copies without showing

**Catch keys before they leak**
* Flags keys for GitHub, GitLab, AWS, Stripe, Slack, Google, OpenAI, Anthropic and npm, private keys and hard-coded passwords
* **Kubernetes Secrets:** every value shows as dots, and keys hidden inside the base64 are found. Click **Allow here** when a file is meant to hold secrets: the warnings stop, the values stay as dots
* Also flags and hides random-looking strings with no known format, such as `x = "Qx7f…"`. Click **Not a secret** to stop flagging one, and **Share with team** to save that for everyone (as a hash, in `.ignoreit.json`). The commit guard ignores these, so they never block a commit
* **Move to .env:** moves the key to `.env` and puts the variable in your code (`process.env.NAME`, `os.environ["NAME"]` and more, in 25 languages and file types)
* **GitHub Actions workflows:** a guide with buttons to copy the value, open your repository secrets and replace it with `${{ secrets.NAME }}`. Links for AWS Secrets Manager, Vault, Google, Azure, 1Password and Doppler
* **launch.json:** moves a key from `env` to `.env` and adds `envFile`
* Warns when a staged file contains a key, with an **Unstage** button
* **Commit guard** (off by default): blocks commits that add a key. Works with husky and existing hooks

**Check in CI**
* Add ignoreit to GitHub Actions to fail a build when a key or a `.env` file is about to be committed. Values are never printed:
  ```yaml
  - uses: actions/checkout@v4
  - uses: marcdomain/ignoreit@v7
  ```
* On GitLab, Bitbucket, Azure DevOps, Jenkins and other CI systems, use the container image `ghcr.io/marcdomain/ignoreit:7`:
  ```yaml
  # GitLab: .gitlab-ci.yml
  ignoreit:
    image: ghcr.io/marcdomain/ignoreit:7
    script: ignoreit check
  ```
  ```yaml
  # Bitbucket: bitbucket-pipelines.yml
  pipelines:
    default:
      - step:
          name: ignoreit
          image: ghcr.io/marcdomain/ignoreit:7
          script:
            - ignoreit check
  ```
  ```yaml
  # Azure DevOps, on a Linux agent: azure-pipelines.yml
  steps:
    - script: docker run --rm -v "$PWD:/repo" ghcr.io/marcdomain/ignoreit:7
  ```
  ```groovy
  // Jenkins, with the Docker Pipeline plugin: Jenkinsfile
  stage('ignoreit') {
    agent { docker { image 'ghcr.io/marcdomain/ignoreit:7' } }
    steps { sh 'ignoreit check' }
  }
  ```
* Anywhere else with Docker, and on your computer: `docker run --rm -v "$PWD:/repo" ghcr.io/marcdomain/ignoreit:7`
* Files in `ignoreit.secretAllow` are skipped, and so are values your team marked **Not a secret** (`.ignoreit.json`)
* `@v7`, or `:7` for the image, always has the newest checks, so an update can find a secret that was missed before and fail the build. To update when you choose, use an exact version, such as `@v7.10.8` or `:7.10.8`
* On GitHub, `exceptions-from: target` reads both lists from the branch a pull request goes to, so a change can't excuse its own secrets

**Find what already leaked**
* Checks every commit on every branch for keys, and shows the commit that added each one
* **Revoke** opens the page to replace the key. It's offered once the key is in a commit

**Keep secrets out of builds**
* Warns when a file on your list would be packed into a Docker image, npm package or VS Code extension, including in subfolders
* One click adds it to `.dockerignore`, `.npmignore` or `.vscodeignore`

**Tidy up**
* Shows `.env` variables missing from `.env` or from `.env.example`. Adds names, never values
* Shows what each `.gitignore` rule matches, and removes repeated rules
* Suggests rules for Node.js, Python, Go, Rust and more

## Where to click

| Place | What's there |
|---|---|
| ignoreit panel (activity bar) | Everything found, a fix button on each, and all actions |
| Status bar shield | Status, issues and actions |
| Status bar eye, next to the shield | Turn hiding secrets on screen on or off |
| Protected view (`.env`, credential files) | Show, Copy, Edit, Delete, Add variable, Show all, Open as code |
| Above the line the cursor is on | Show \| Copy \| Move to .env \| How to fix \| Ask AI \| Not a secret |
| Eye at the top right of the editor | Show or hide all values |
| Lightbulb on a flagged line | Move to .env, revoke, dismiss, ignore the file |
| Right-click (Explorer, editor or tab) | Ignore, why ignored, show or hide values, always open with values hidden, Copy without secrets, scan |
| AI tools (panel) | Choose the AI tools that must not read your secrets |
| Chat | `@ignoreit /scan`, `/gitignore`, `/example`, `/protect` |
| Get started (panel or shield) | Walkthrough with a button per step |
| Help (panel or shield) | Get started, the guide, report a problem, suggest a feature |

Every command is also in the Command Palette under `ignoreit:`.

## Settings

All optional. **User** settings apply to every project. A project's `.vscode/settings.json` applies to that project and takes priority.

| Setting | Default | What it does |
|---|---|---|
| `ignoreit.array` | `[".env", "*.pem"]` | Files and folders to keep out of Git. Wildcards work |
| `ignoreit.additionalFeatures` | all on, except `updateEnvExample` | Checkboxes to turn features on or off (below) |
| `ignoreit.hideValuesIn` | `["credentials", ".npmrc", ".netrc", "*.tfvars", "secrets.*", …]` | Files where every value is hidden |
| `ignoreit.hideAgainAfter` | `60` | Seconds until a shown value hides again. `0` = never |
| `ignoreit.clearClipboardAfter` | `0` | Seconds until a copied secret is cleared from the clipboard, such as `30`. `0` = never |
| `ignoreit.aiIgnoreFiles` | `[".cursorignore", ".codeiumignore", ".aiexclude"]` | AI ignore files to update. `[]` = off |
| `ignoreit.secretAllow` | `[]` | Files and folders the key checks skip |
| `ignoreit.additionalFiles` | `[]` | Other ignore files to update, such as `.dockerignore` |

**Additional features** (checkboxes in Settings):

| Option | What it does |
|---|---|
| `hideValues` | Hide secret values on screen. The status bar eye turns it on or off |
| `followScreenSharing` | Hide secret values while your screen is shared or recorded (macOS, Windows, and Linux on Wayland), or a screen recorder says so |
| `hideOnBlur` | Hide shown values when VS Code loses focus |
| `scanSecrets` | Flag possible keys in open files |
| `findRandomStrings` | Also flag and hide random-looking strings |
| `alertNewSecrets` | Notify when a key is pasted or written by an AI agent |
| `blockAiAgents` | Keep your list away from the AI tools a project uses |
| `checkStaged` | Warn about keys in staged files |
| `checkPackaging` | Warn about files packed into builds |
| `scanHistory` | Check past commits for keys |
| `checkEnv` | Compare `.env` with `.env.example` |
| `updateEnvExample` | Keep `.env.example` updated with names from `.env` (off by default) |
| `suggestTemplates` | Offer project suggestions once |
| `explorerBadges` | Explorer badges: `!` exposed, `S` key, `✓` protected |
| `codeLens` | Show what each `.gitignore` rule matches |
| `statusBar` | Show the status bar shield |

In `settings.json`, list only what you change, for example `"ignoreit.additionalFeatures": { "statusBar": false }`. Settings from before 7.9.0, such as `"ignoreit.statusBar": false`, still work.

False alarm? Dismiss it from the lightbulb, or add `ignoreit:allow` to the line.

## Privacy

Runs on your computer. No telemetry. Secret values never appear in messages, the panel or guides.

The AI features run only when you click them, and use the model already in your editor, such as GitHub Copilot. They send names, file paths and the shape of a value, never a value. Every prompt is checked again just before it is sent, and anything that looks like a key is replaced with `<hidden>`.

ignoreit creates an empty `~/.ignoreit` folder, where a screen recorder can say you're sharing your screen. ignoreit only reads it, and it can only hide values. Every second or two, ignoreit asks your system whether an app is capturing the screen: macOS answers yes or no, Windows keeps a list of apps that did in the registry (ignoreit also checks that the app is still running), and Linux lists PipeWire's video streams. On macOS it also checks whether Zoom shows its sharing border. It reads process names and window layers only, never window titles or your screen.

## What's new in 7.10.10

* Secrets now hide while you share or record your screen on Windows too, and on Linux desktops that use Wayland

## What's new in 7.10.9

* On macOS, secrets hide while you share your screen in WhatsApp, Teams, Meet, Slack or any other app, not only Zoom, and while it's recorded

## What's new in 7.10.8

* Check for secrets on GitLab, Bitbucket and other CI systems, with the container image `ghcr.io/marcdomain/ignoreit:7`

## What's new in 7.10.7

* Finds many more keys: SendGrid, Slack and Discord webhooks, Hugging Face, PyPI, Docker Hub, Vault, Twilio and others, database URLs with a password, and passwords without quotes in config files
* The commit guard updates itself, so it always has the newest checks
* **Not a secret** can be shared with your team and the CI check
* The CI check fails on these too. To update when you choose, use an exact version, such as `marcdomain/ignoreit@v7.10.7`

## What's new in 7.10.6

* New website: [marcdomain.dev](https://marcdomain.dev). **Read the guide** opens it

## What's new in 7.10.5

* Zoom: secrets now hide only while you share your screen, not for the whole meeting. macOS only for now

## What's new in 7.10.4

* Secrets hide by themselves while you share your screen in Zoom
* Kubernetes Secrets: values show as dots, and keys inside the base64 are found. **Allow here** stops warnings for a file meant to hold secrets
* Check for secrets in GitHub Actions with `marcdomain/ignoreit@v7`
* A 45-second demo at the top, and every scene of the full demo recorded again

## What's new in 7.10.3

* The logo at the top of the Marketplace page shows as an image

## What's new in 7.10.2

* New demo showing the **Secrets hidden** button and hiding while you share your screen

## What's new in 7.10.1

* One-click button in the status bar to hide or show secrets
* Secrets hide automatically while you share your screen, with a screen recorder that supports it
* The status bar shield is just the icon when all is well

## What's new in 7.10.0

* AI tools such as Claude Code and Cursor are kept away from your secrets
* A notification when a key is pasted or written by an AI agent
* Random-looking strings are flagged and hidden too
* Copy without secrets, for pasting into a chat
* Choose code files that always open with values hidden
* **Open as text** is now **Open as code**
* With an AI model in VS Code: Ask AI, describe `.env.example`, AI ignore suggestions, what to do after a leak, and `@ignoreit` in the chat

## What's new in 7.9.2

* `.env` and credential files open in a protected view where values are never drawn, not even for a moment at startup

## What's new in 7.9.1

* **Show**, **Copy** and **Move to .env** now appear above the line you click, and work with a normal click

## What's new in 7.9.0

* Keys in GitHub Actions workflows, with a step-by-step fix guide
* Keys in `launch.json` move to `.env`; keys in `tasks.json` are flagged
* Revoke is offered only once a key is committed
* Getting-started walkthrough
* Move to .env: click a name instead of typing
* Settings: 12 on/off options are now checkboxes in one setting, **Additional features**. Old settings still work

[Full changelog](https://github.com/marcdomain/ignoreit/blob/master/CHANGELOG.md)

## Requirements

VS Code 1.57+ and Git 2.26+. The AI features need VS Code 1.95+ and an AI model in the editor; without them, their buttons don't show. Works locally and in Remote SSH, WSL, Dev Containers and Codespaces. Not supported in vscode.dev or github.dev.

## Feedback

[Open an issue](https://github.com/marcdomain/ignoreit/issues) · [LinkedIn](https://www.linkedin.com/in/marcdomain) · [GitHub](https://www.github.com/marcdomain) · [Website](https://marcdomain.dev)

Like ignoreit? [Buy me a coffee ☕️](https://www.buymeacoffee.com/marcdomain)
