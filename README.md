<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo-dark.png">
    <img alt="ignoreit" src="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo.png" width="300">
  </picture>
</p>

<p align="center"><b>Keep secrets out of Git, AI tools and screen shares.</b><br>
<a href="https://marketplace.visualstudio.com/items?itemName=marcdomain.ignoreit">Install from the VS Code Marketplace</a> · Free · Windows, macOS, Linux</p>

![ignoreit in VS Code, all by clicking: install, settings, .env values hidden on screen, showing one value, adding new .env names to .env.example, moving a pasted key to .env by clicking a name, a warning for a staged secret, a key found in Git history, the commit guard, keeping .env out of a Docker image, fixing a key in a GitHub workflow, .gitignore rule counts and sharing settings with a team](https://raw.githubusercontent.com/marcdomain/ignoreit/master/assets/demo.gif)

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

**Hide secrets on screen**
* `.env` and credential files (`.npmrc`, `.netrc`, `*.tfvars`, `secrets.*`, `*.pem`…) open in a **protected view**: each value shows as `••••••••` from the first moment, even when VS Code restores the file at startup. Click **Show**, **Copy**, **Edit** or **Delete** next to a value, **Add variable**, **Show all**, or **Open as text**
* In code and config files, secret-named values, URL passwords and API keys show as `••••••••`. Click a line, then click **Show** above it to see that one value
* Shown values hide again when you move on, after 60 seconds, or when VS Code loses focus. **Copy** copies without showing

**Catch keys before they leak**
* Flags keys for GitHub, GitLab, AWS, Stripe, Slack, Google, OpenAI, Anthropic and npm, private keys and hard-coded passwords
* **Move to .env:** moves the key to `.env` and puts the variable in your code (`process.env.NAME`, `os.environ["NAME"]` and more, in 25 languages and file types)
* **GitHub Actions workflows:** a guide with buttons to copy the value, open your repository secrets and replace it with `${{ secrets.NAME }}`. Links for AWS Secrets Manager, Vault, Google, Azure, 1Password and Doppler
* **launch.json:** moves a key from `env` to `.env` and adds `envFile`
* Warns when a staged file contains a key, with an **Unstage** button
* **Commit guard** (off by default): blocks commits that add a key. Works with husky and existing hooks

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
| Protected view (`.env`, credential files) | Show, Copy, Edit, Delete, Add variable, Show all, Open as text |
| Above the line the cursor is on | Show \| Copy \| Move to .env \| How to fix |
| Eye at the top right of the editor | Show or hide all values |
| Lightbulb on a flagged line | Move to .env, revoke, dismiss, ignore the file |
| Right-click (Explorer or editor) | Ignore, why ignored, show or hide values, scan |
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
| `ignoreit.aiIgnoreFiles` | `[".cursorignore", ".codeiumignore", ".aiexclude"]` | AI ignore files to update. `[]` = off |
| `ignoreit.secretAllow` | `[]` | Files and folders the key checks skip |
| `ignoreit.additionalFiles` | `[]` | Other ignore files to update, such as `.dockerignore` |

**Additional features** (checkboxes in Settings):

| Option | What it does |
|---|---|
| `hideValues` | Hide secret values on screen |
| `hideOnBlur` | Hide shown values when VS Code loses focus |
| `scanSecrets` | Flag possible keys in open files |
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

Runs only on your computer. No telemetry, nothing sent anywhere. Secret values never appear in messages, the panel or guides.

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

VS Code 1.57+ and Git 2.26+. Works locally and in Remote SSH, WSL, Dev Containers and Codespaces. Not supported in vscode.dev or github.dev.

## Feedback

[Open an issue](https://github.com/marcdomain/ignoreit/issues) · [LinkedIn](https://www.linkedin.com/in/marcdomain) · [GitHub](https://www.github.com/marcdomain) · [Website](https://www.marcdomain.dev)

Like ignoreit? [Buy me a coffee ☕️](https://www.buymeacoffee.com/marcdomain)
