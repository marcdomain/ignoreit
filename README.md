<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo-dark.png">
    <img alt="ignoreit" src="https://raw.githubusercontent.com/marcdomain/ignoreit/master/brand/ignoreit-logo.png" width="300">
  </picture>
</p>

# ignoreit: keep secrets out of Git

VSCODE Extension that keeps secrets out of Git. It automatically ignores files and folders, spots leaks, and can guard your commits.

![ignoreit in VS Code, all by clicking: open a project and it is protected, stop tracking a committed key, create a .env file, right-click to ignore with undo, a pasted key is flagged, the commit guard blocks the commit, project suggestions and .gitignore cleanup](https://raw.githubusercontent.com/marcdomain/ignoreit/master/assets/demo.gif)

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

* **ignoreit panel:** click the folder icon in the activity bar. It shows exposed files, possible secrets and missing variables live, with a button for every action. A badge shows how many files are exposed.
* **Status bar shield:** click it for exposed files and every action.
* **Right-click** any file in the Explorer for the ignoreit menu.

### Protect secrets

* **Already in Git:** warns when Git tracks a file on your list, and offers to stop tracking it. Old commits keep the contents, so replace any secret that was pushed.
* **Status bar shield:** green when your files are protected, red when one is exposed. Click it for details.
* **Secret scanner:** underlines possible keys and passwords. Use the quick fix to dismiss a false alarm, or add `ignoreit:allow` to the line.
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
| `ignoreit.additionalFiles` | `[]` | Other existing ignore files to update, such as `.dockerignore` |
| `ignoreit.checkEnv` | `true` | Show missing `.env` variables |
| `ignoreit.scanSecrets` | `true` | Underline possible secrets in open files |
| `ignoreit.secretAllow` | `[]` | Files and folders the secret checks skip |
| `ignoreit.suggestTemplates` | `true` | Offer project suggestions once |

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
