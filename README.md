<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo-dark.png">
    <img alt="ignoreit" src="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo.png" width="300">
  </picture>
</p>

# ignoreit: keep secrets out of Git

VSCODE Extension that keeps secrets out of Git and AI tools. It automatically ignores files and folders, hides secret values on screen, finds leaks in your code and Git history, and can guard your commits.

![ignoreit in VS Code, all by clicking: install, settings, .env values hidden on screen, AI ignore files, Explorer badges, a key found in Git history with one-click revoke, .gitignore rule counts, stop tracking a committed key, the commit guard and cleanup](https://raw.githubusercontent.com/marcdomain/ignoreit/master/assets/demo.gif)

## Install

[https://marketplace.visualstudio.com/items?itemName=marcdomain.ignoreit](https://marketplace.visualstudio.com/items?itemName=marcdomain.ignoreit)

## Requirements

A trusted `git repository` opened in VSCODE 1.57 or later, with Git 2.25 or later installed.

## Features

By default, the following files would be ignored with the help of ignoreit. You can add more files to it as you wish.

```json
"ignoreit.array": [".env", "*.pem"]
```

Conditionally enable automatic updates to .env.example file based on truncated .env content

```json
"ignoreit.updateEnvExample": false
```

<img width="647" height="287" alt="vscode-settings" src="https://github.com/user-attachments/assets/1edd1e9a-6d3d-4b04-b3c7-3a72d8f01cf1" />

* Install and navigate to vscode `settings` or `settings.json` page.
* Set `"ignoreit.array": [".env", "*.pem"]` to include the files and folders you'd always want to ignore. Feel free to modify it anytime.
* If any of the files or folders specified in the array exists in your project directory, `ignoreit` extension will add it to the `.gitignore` file.
* If `.gitignore` file does not exist in your project directory, `ignoreit` extension will create a `.gitignore` file and fill in the files you're to ignore.
* The `.gitignore` content will be the files in your project directory that corresponds to the `ignoreit.array`
* You can manually add other files to the `.gitignore` file. New files are always appended to the existing ones.
* If `.env` file is part of the files in your directory, `ignoreit` extension will optionally create a `.env.example` file and fill it with the the truncated contents of your .env file, if `"ignoreit.updateEnvExample": true` - only variables are filled in, values are left behind. New variables are added to `.env.example` automatically. Comments are never copied.
* You can use wildcards to specify files ending in certain patterns (example: `"*.pem"`)

### Click, don't type

* **ignoreit panel:** click the folder icon in the activity bar. It shows exposed files, possible secrets, secrets in Git history and missing variables live, with a button for every action: stop tracking, revoke, dismiss, commit guard on/off, values shown/hidden, AI tools. A badge shows how many files are exposed.
* **Status bar shield:** click it for exposed files and every action.
* **Right-click** any file in the Explorer, or anywhere in an open file, for the ignoreit menu: ignore it, see why it's ignored, show or hide secret values, scan for secrets.
* **Eye button** at the top right of the editor shows or hides secret values.
* **Quick fix** (the lightbulb) on a flagged key: revoke it, dismiss it, or ignore the file.
* **`.gitignore` rule counts** are links: click to see the files, stop tracking, or clean up.
* **Notifications** have buttons: Undo, Stop tracking, Show.

Every command is also in the Command Palette under `ignoreit:`, if you prefer typing.

### New in 7.8

* **Safe to screen share:** secret values show as dots on screen, so they never leak in a screen share, stream or screenshot:
  * every value in `.env` files and credential files: `credentials` (such as `~/.aws/credentials`), `.npmrc`, `.pypirc`, `.netrc`, `.pgpass`, `.git-credentials`, `*.tfvars`, `secrets.*`, `*.secret(s)`, `*.properties`
  * values named like a secret in config files, even without quotes: `password: …`, `client_secret = …`, `"apiKey": …`, `- DB_PASSWORD=…`. Names that only describe a secret, such as `password_file`, `token_url` or `max_tokens`, stay visible, and so do references like `${TOKEN}`
  * passwords in URLs: `postgres://admin:••••••••@db/app`
  * API keys and private keys in any file (warning-colored dots)

  **To unhide:** click the eye button at the top right of the editor, right-click in the editor and choose **Show secret values**, or click **Values on screen** in the panel. Click again to hide. To stop hiding a file type, remove it from `ignoreit.hideValuesIn`; to turn hiding off entirely, set `ignoreit.hideValues` to `false`.
* **Keep secrets from AI tools:** AI assistants can read files that Git ignores. ignoreit keeps your list in `.cursorignore` (Cursor), `.codeiumignore` (Windsurf) and `.aiexclude` (Gemini Code Assist). They're only created when a project has something on your list. Add `.aiignore` for JetBrains AI Assistant. GitHub Copilot doesn't read a file like this: its content exclusion is set by organization admins.
* **Secrets in Git history:** ignoring or deleting a file doesn't remove it from old commits. ignoreit checks every commit on every branch in the background, and lists each key with the commit that added it. Click one to see the file as it was then.
* **One-click revoke:** the quick fix and the panel's link button open the page where you revoke the key, for GitHub, GitLab, AWS, Stripe, Slack, Google, OpenAI, Anthropic and npm.
* **Explorer badges:** `!` exposed, `S` possible secret, `✓` protected.
* **`.gitignore` rule counts:** above each rule: `ignores 3 files`, `keeps keep.log`, `2 tracked files still committed` or `repeated on line 9, so this line has no effect`. Click to see the files, or to stop tracking.

Every new feature is on by default and can be turned off in Settings:

```json
"ignoreit.hideValues": false,
"ignoreit.aiIgnoreFiles": [],
"ignoreit.scanHistory": false,
"ignoreit.explorerBadges": false,
"ignoreit.codeLens": false
```

### Protect secrets

* **Already in Git:** warns when Git tracks a file on your list, and offers to stop tracking it. Old commits keep the contents, so replace any secret that was pushed.
* **Status bar shield:** green when your files are protected, red when one is exposed. Click it for details.
* **Secret scanner:** underlines possible keys and passwords, with a quick fix to revoke the key. Use the quick fix to dismiss a false alarm, or add `ignoreit:allow` to the line.
* **Commit guard:** run `ignoreit: Turn on commit guard` to block commits containing secrets. It is off by default, needs a repository without its own pre-commit hook, and can be skipped with `git commit --no-verify`.

### Save time

* **Right-click to ignore** a file, file type or folder, or ignore it just for yourself.
* **Undo** any rule ignoreit adds. It won't be added again unless you run `ignoreit: Reset undone rules and dismissed warnings`.
* **Why is this ignored?** shows the exact rule and line.
* **Project suggestions** for Node.js, Python, Go, Rust and more.
* **Clean up .gitignore** removes redundant rules after a preview.
* **Missing variables:** shows what `.env` lacks compared with `.env.example`.

## Extension Settings

| Setting | Default | What it does |
|---|---|---|
| `ignoreit.array` | `[".env", "*.pem"]` | Files and folders to always ignore |
| `ignoreit.updateEnvExample` | `false` | Keep `.env.example` updated |
| `ignoreit.hideValues` | `true` | Hide secret values on screen |
| `ignoreit.hideValuesIn` | `["credentials", ".npmrc", ".netrc", "*.tfvars", "secrets.*", …]` | Credential files where every value is hidden |
| `ignoreit.aiIgnoreFiles` | `[".cursorignore", ".codeiumignore", ".aiexclude"]` | AI tool ignore files to keep your list in. `[]` turns it off |
| `ignoreit.scanSecrets` | `true` | Underline possible secrets in open files |
| `ignoreit.scanHistory` | `true` | Look for secrets in past commits, in the background |
| `ignoreit.explorerBadges` | `true` | Mark exposed, secret and protected files in the Explorer |
| `ignoreit.codeLens` | `true` | Show what each `.gitignore` rule matches |
| `ignoreit.checkEnv` | `true` | Show missing `.env` variables |
| `ignoreit.suggestTemplates` | `true` | Offer project suggestions once |
| `ignoreit.secretAllow` | `[]` | Files and folders the secret checks skip |
| `ignoreit.additionalFiles` | `[]` | Other existing ignore files to update, such as `.dockerignore` |

`ignoreit.array` should exist as one of the keys in your VSCODE `settings.json` file, and the value should be an array of the files you wish to automatically add to `.gitignore` file in all your project (if the files or folders exist in your project). See example below

```json
"ignoreit.array": [".env", "*.pem", "node_modules", "coverage"]
```

## Known Issues

No known issues

### Contact

* [LinkedIn](https://www.linkedin.com/in/marcdomain)
* [GitHub](https://www.github.com/marcdomain)
* [Website](https://www.marcdomain.dev)

### If you would like to buy me coffee ☕️ 😍

https://www.buymeacoffee.com/marcdomain
