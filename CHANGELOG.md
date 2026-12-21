# Changelog

**English** | [Deutsch](CHANGELOG.de.md)

All notable changes to FreakItOut Server Control Center are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.2.0] - 2026-12-21

### Added
- Global read-only item inventory search by name or ID across inventory, mailbox, auction house and
  guild bank, with locations and character links.
- Character transfers to another account, restricted to offline characters and requiring confirmation.
- Internal support notes on accounts and characters, also visible in ticket details but not in game;
  note operations appear in the action log without their text.
- Scheduled in-game announcements daily or weekly at a fixed minute, optionally only while players
  are online, with test announcements and per-day deduplication; they run only while the panel is open.
- Optional database-backup encryption using AES-256-GCM and scrypt (`.sql.gz.enc`/`.sql.enc`), with
  DPAPI-protected password storage, password-based verification/restore and support for existing
  unencrypted backups.
- Optional panel lock with a 4–12 digit PIN, manual and inactivity locking, failed-attempt rate
  limiting and fail-closed handling of a damaged lock file.

### Changed
- Character links in item-search results use `charGuid`.
- Item localization falls back from the `ID` locale column to `entry`, then to the base item name.
- Backup settings are written atomically.
- The selected restore anchor remains in place when verification or restore fails.
- Verification and restore accept a supplied password, including after the saved password changes.
- The saved backup password can be deleted.

### Security
- Backups use AES-256-GCM with a scrypt-derived key; the GCM authentication tag is verified before
  any SQL is passed to `mysql`.
- The panel lock fails closed on a damaged lock file and rate-limits failed attempts.
- `panel-lock.json` is written atomically and stores only a salt and scrypt hash, never a plain-text PIN.
- Internal note text is not written to the audit/action log.

### Known limitations
- The EXE is unsigned.
- The panel lock is only a local screen lock, and its failed-attempt counter exists only in the
  current process; it does not replace a Windows user account.
- Encrypted backups cannot be restored without their password.
- Scheduled announcements run only while the panel is open.
- Item search is read-only.

## [1.1.0] - 2026-12-19

### Added
- Panel update check against the latest GitHub release (12 h cache, release notes, open-release
  link, manual check; dashboard banner and settings card).
- Credential encryption with Windows DPAPI/`safeStorage` for MySQL/SOAP passwords and the webhook
  URL, with transparent migration, export without secrets by default (optional plain-text export)
  and import checks.
- Ticket notifications and a sidebar badge (60 s watcher, new ticket IDs).
- Player session log (60 s sampling, up to 500 sessions, active/ended, online duration and
  character info, bots excluded, panel must be running).
- Quest tab in the character detail view (`character_queststatus`, localized titles, status
  filter/search, real progress targets, timers, read-only).
- Comparison of versioned configuration backups with the current state (read-only,
  symlink-protected).

### Changed / Security
- `config.json` now stores passwords and the webhook URL encrypted (`dpapi:v1:`); plain text
  exists only in memory. Ciphertext is preserved if decryption fails.
- Export/import helpers hardened; panel-update URL allowlist and SemVer checks; fewer config
  writes; symlink hardening; preload event check.

### Known limitations
- Sessions are approximate only (60 s sampling, panel must be running).
- DPAPI data is bound to the Windows user/computer.
- The EXE is unsigned.

## [1.0.2] - 2026-11-19

### Changed
- Project and application renamed from **FrakItOut** to **FreakItOut** throughout the app, package
  metadata, documentation and release artifacts.
- GitHub repository renamed to `FreakItOut-Server-Control-Center`; existing links redirect.

## [1.0.1] - 2026-11-19

### Added
- README (German and English) now states that existing repacks can be managed as well, while the
  guided installation continues to use the official AzerothCore source.

### Fixed
- On first start the dashboard could appear while the setup status was still being checked, which
  made it look as if the setup wizard never loaded. A loading screen is shown until the check is
  finished, then the wizard opens when the installation is incomplete.
- If the setup status check fails, the wizard is now shown instead of silently treating the panel as
  configured.

## [1.0.0] - 2026-11-18

First public release. The panel was developed over 42 iterative improvement rounds; this entry
summarizes the functionality at release time instead of listing every intermediate step.

### Added

**Installation and updates**
- Guided setup from the official AzerothCore source, including prerequisite checks, clone,
  CMake build, database import and client data.
- Update checks with commit list, backup before the update, database rollback on import failure
  and a forced rebuild when modules changed.
- Nightly maintenance (backup → update → build → database), scheduled worldserver restarts with
  in-game warnings and optional RAM-threshold restarts.
- Module installation from Git URLs or `owner/repo` shorthand, with preflight checks, direct
  catalog install, batch install, optional SQL import, config generation and a “build now”
  hand-off.
- Module update checks via `git fetch`, module removal and versioned module configuration backups.

**Server control**
- Start, stop and restart worldserver, authserver and MySQL, including startup phases.
- Live console with per-service filters, search, first-error jump and SOAP command input.
- Port checks before start, port owner diagnosis, crash auto-restart and a service watchdog for
  running-but-unreachable services.
- Server event history, resource metrics, system history (RAM/CPU, database size, free disk) and a
  log archive with context search.

**Players and support**
- Accounts with search, pagination, password/GM level/email changes, lock/unlock, bulk password
  reset and bulk deletion with a mandatory backup.
- Characters with inventory, mailbox, rename, teleport, talent reset and deletion.
- Online players with zone/class filter and quick SOAP actions.
- Guild overview with roster, leader and guild bank; economy overview with gold, auctions and mail.
- Bans with search, manual cleanup and optional daily cleanup.
- Support tickets from `gm_ticket` with comments, replies, assignment, close and reopen.
- Account security overview with GM accounts, locks, failed logins, shared IPs and inactivity.

**Data and configuration**
- Compressed database backups with retention, verification in throwaway databases, restore preview
  with row-count comparison and an optional second backup target.
- Read-only SQL console with automatic row limit, timeout, history and CSV export.
- Module configuration editor with change preview and versioned backups.
- Rate presets, direct `worldserver.conf`/`authserver.conf` editing and config migration after core
  updates.
- Action log with area filters, search, export and retention.

**Quality of life**
- German and English UI with translation checks in the test suite.
- Modern dark/light theme, command palette, favorites and collapsible sidebar.
- Desktop notifications, notification center, Discord webhook, tray support and panel autostart.
- Health check, disk-space overview, cleanup helpers and diagnostic exports.

### Changed
- Replaced the external server console with a single in-panel console.
- Server start now uses hidden consoles; the database no longer opens a Windows Terminal window.
- Database shutdown uses `mysqladmin shutdown` because MySQL 8.4 keeps the listening socket in a
  child process.

### Fixed
- Database stop could leave the MySQL child process and port 3306 running.
- React error boundary crash on the ticket page caused by a missing `formatDate` import.
- Module configurations were not linked in the installed-module list when the folder name differed
  from the configuration name.
- Various route, i18n and build-freshness regressions caught by the check suite.

### Security
- `config.json` permissions are restricted to the current Windows user.
- SQL console is read-only and rejects multiple statements, `INTO OUTFILE`, `LOAD_FILE`,
  `FOR UPDATE` and similar dangerous constructs.
- Module SQL import and restores create a database backup first and abort if it fails.
- Bulk account deletion aborts when the mandatory backup fails.

### Known limitations
- Windows only.
- The portable EXE is not code-signed, so SmartScreen may warn.
- The panel manages an existing AzerothCore installation; it does not ship a game client, game data
  or a repack.
- Some destructive paths (restore, bulk delete, module SQL) are guarded by backups but were not
  executed against production data during automated tests.
