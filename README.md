<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo-dark.png">
    <img alt="ignoreit" src="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo.png" width="300">
  </picture>
</p>

<p align="center"><b>Keep secrets out of Git, AI tools and screen shares.</b><br>A VS Code extension where every feature is one click away.</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=marcdomain.ignoreit"><b>Install from the VS Code Marketplace</b></a>
  · Free · Windows, macOS and Linux
</p>

![ignoreit in VS Code, all by clicking: install, settings, .env values hidden on screen, showing one value, adding new .env names to .env.example, moving a pasted key to .env by clicking a name, a warning for a staged secret, a key found in Git history, the commit guard, keeping .env out of a Docker image, fixing a key in a GitHub workflow, .gitignore rule counts and sharing settings with a team](https://raw.githubusercontent.com/marcdomain/ignoreit/master/assets/demo.gif)

## Why ignoreit?

* **A forgotten `.gitignore` line is all it takes.** One `.env` committed by mistake, and your keys are in Git history for good.
* **Secrets leak on screen too.** A screen share, a stream or a screenshot can show the contents of `.env` to everyone watching.
* **Keys get pasted where they don't belong:** in code, in GitHub Actions workflows, in `launch.json`.

ignoreit handles all of this quietly in the background, and tells you, with a button to fix it, when something needs you.

## Get started in 30 seconds

1. **Install ignoreit.** A short walkthrough opens to show you around.
2. **Open any project that uses Git.** `.env` and `*.pem` are protected straight away, with nothing to set up.
3. **Add your own files** (optional): open **Settings**, search for **ignoreit**, and click **Add Item** under **Ignoreit: Array**.

> **Set your list once in your User settings, and it applies to every project you open.** Want your whole team protected the same way? Click **Share settings with your team** in the ignoreit panel.

## What it does

### 🙈 Keeps files out of Git and AI tools

* Adds the files on your list to `.gitignore` as soon as they show up in a project, and creates `.gitignore` if there isn't one.
* Keeps the same list in `.cursorignore` (Cursor), `.codeiumignore` (Windsurf) and `.aiexclude` (Gemini Code Assist), because AI assistants can read files Git ignores.
* Warns when Git **already tracks** a file on your list, and stops tracking it with one click. Your copy stays on disk.
* **Right-click any file** to ignore it, its file type or its folder, or to ignore it just for you. **Why is this ignored?** shows the exact rule and line.
* **Undo** is one click on every rule ignoreit adds.

### 👀 Hides secrets on screen

Safe for screen shares, streams and screenshots. These show as `••••••••`:

* every value in `.env` and credential files: `~/.aws/credentials`, `.npmrc`, `.netrc`, `.pgpass`, `*.tfvars`, `secrets.*` and more
* values named like a secret in config files (`password: …`, `"apiKey": …`), and passwords in URLs (`postgres://admin:••••••••@db/app`)
* API keys and private keys in any file

**To see one value,** hover its line and click **Show this value**. It hides again when you move on, after 60 seconds, or when you switch away from VS Code. The hover never shows the value itself. **To show them all,** click the eye at the top right of the editor.

### 🔑 Catches keys before they leak

* **Underlines possible keys** for GitHub, GitLab, AWS, Stripe, Slack, Google, OpenAI, Anthropic and npm, plus private keys and passwords.
* **Move to `.env` in one click:** the key goes into `.env`, and your code uses the variable instead (`process.env.GITHUB_TOKEN`, `os.environ["…"]`, `os.Getenv("…")` and more, in 25 languages and file types). Click a suggested name. `.env` gets ignored, and the name is added to `.env.example`.
* **GitHub Actions workflows:** **How to fix this** opens a guide with buttons to copy the value, open your repository's secrets page and replace the value with `${{ secrets.NAME }}`. Using AWS Secrets Manager, Vault, Google, Azure, 1Password or Doppler? The guide links each one's GitHub Action.
* **`launch.json`:** one click moves a key from `env` to `.env`, and adds `envFile` so debugging still works.
* **Before you commit:** a warning, with an **Unstage** button, when a staged file contains a key or a `.env` file is staged.
* **Commit guard:** blocks any commit that adds a key, from VS Code or the terminal. It works alongside husky and your other hooks. It's off until you turn it on.

### 🕵️ Finds what already leaked

* **Git history:** ignoring or deleting a file doesn't remove it from old commits. ignoreit checks every commit on every branch and lists each key with the commit that added it.
* **One-click revoke** opens the page where you replace the key. You're only asked to revoke once a key is in a commit, since a key that was never committed hasn't leaked.

### 📦 Keeps secrets out of builds

Git may ignore `.env`, but Docker, npm and VS Code extension packaging read files from disk. ignoreit warns when a file on your list would be packed, including builds in subfolders and compose build contexts, and adds it to `.dockerignore`, `.npmignore` or `.vscodeignore` in one click.

### 🧹 Tidies up

* **`.env` in sync:** shows variables `.env` is missing compared with `.env.example`, and names `.env.example` doesn't list yet. One click adds the names, never the values.
* **`.gitignore` rule counts:** above each rule, see what it ignores, keeps or still commits. Click to see the files, or remove repeated rules after a preview.
* **Project suggestions** for Node.js, Python, Go, Rust and more.

## Everything by clicking

No typing needed. Every feature is in at least one of these places:

| Where | What you'll find |
|---|---|
| **ignoreit panel** (the folder icon in the activity bar) | Everything ignoreit found, with a fix button on each item, and every action |
| **Status bar shield** | Green when you're protected. Click it for issues and actions |
| **Hover a line with a hidden value** | Show this value · Copy · Move to .env · How to fix this |
| **Lightbulb** on a flagged line | Move to .env, revoke, dismiss a false alarm, ignore the file |
| **Right-click** in the Explorer or an editor | Ignore, why is this ignored, show or hide values, scan for secrets |
| **Notifications** | Undo · Stop tracking · Unstage · Add · Revoke |
| **Get started** walkthrough | A button for each step |

Prefer the keyboard? Every command is also in the Command Palette under `ignoreit:`.

## Settings

Everything works without changing a setting. Set them in your **User** settings to apply to every project, or in a project's `.vscode/settings.json` (what **Share settings with your team** does) to apply to everyone on that project. Project settings take priority.

| Setting | Default | What it does |
|---|---|---|
| `ignoreit.array` | `[".env", "*.pem"]` | Files and folders to always keep out of Git. Wildcards work, such as `"*.pem"` |
| `ignoreit.updateEnvExample` | `false` | Keep `.env.example` updated with the names in `.env`, never the values |
| `ignoreit.hideValues` | `true` | Hide secret values on screen |
| `ignoreit.hideValuesIn` | `["credentials", ".npmrc", ".netrc", "*.tfvars", "secrets.*", …]` | Files where every value is hidden |
| `ignoreit.hideAgainAfter` | `60` | Seconds before a shown value is hidden again. `0` keeps it shown |
| `ignoreit.hideOnBlur` | `true` | Hide shown values when you switch away from VS Code |
| `ignoreit.aiIgnoreFiles` | `[".cursorignore", ".codeiumignore", ".aiexclude"]` | AI ignore files to keep your list in. Add `.aiignore` for JetBrains AI. `[]` turns it off |
| `ignoreit.scanSecrets` | `true` | Underline possible keys in open files |
| `ignoreit.checkStaged` | `true` | Warn when a staged file contains a possible key |
| `ignoreit.checkPackaging` | `true` | Warn when a file on your list would be packed into a build |
| `ignoreit.scanHistory` | `true` | Look for keys in past commits, in the background |
| `ignoreit.explorerBadges` | `true` | Badges in the Explorer: `!` exposed, `S` possible key, `✓` protected |
| `ignoreit.codeLens` | `true` | Show what each `.gitignore` rule matches |
| `ignoreit.statusBar` | `true` | Show the shield in the status bar |
| `ignoreit.checkEnv` | `true` | Compare `.env` with `.env.example` |
| `ignoreit.suggestTemplates` | `true` | Offer project suggestions once |
| `ignoreit.secretAllow` | `[]` | Files and folders the key checks skip, such as test fixtures |
| `ignoreit.additionalFiles` | `[]` | Other ignore files to keep your list in, such as `.dockerignore` |

A false alarm on one line? Use the lightbulb to dismiss it, or add `ignoreit:allow` to the line.

## Private by design

ignoreit runs entirely on your computer. It sends nothing anywhere and has no telemetry. Secret values never appear in its messages, panel or guides. It only opens a web page when you click a button such as **Revoke** or **Open repository secrets**.

## What's new in 7.9.0

* **Keys in GitHub Actions workflows**, with a step-by-step guide to move them to repository secrets or your own secret store
* **Keys in `launch.json`** move to `.env` in one click, and keys in `tasks.json` are flagged
* **Revoke** is only suggested once a key is in a commit
* **Getting-started walkthrough**
* **Move to .env** offers names to click instead of typing

See the [changelog](https://github.com/marcdomain/ignoreit/blob/master/CHANGELOG.md) for every release.

## Requirements

VS Code 1.57 or later, and Git 2.26 or later. Works on Windows, macOS and Linux, and in Remote SSH, WSL, Dev Containers and Codespaces. The browser versions of VS Code (vscode.dev, github.dev) aren't supported, because they can't run Git.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/marcdomain/ignoreit/issues).

* [LinkedIn](https://www.linkedin.com/in/marcdomain)
* [GitHub](https://www.github.com/marcdomain)
* [Website](https://www.marcdomain.dev)

### Like ignoreit? Buy me a coffee ☕️ 😍

https://www.buymeacoffee.com/marcdomain
