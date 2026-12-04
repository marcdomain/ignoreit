# Change Log

All notable changes to the `ignoreit` extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

- Current release of ignoreit extension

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
