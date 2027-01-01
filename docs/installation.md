# Set up AgentPier on a Mac mini

For Linux, see [One-command installation on Linux](#one-command-installation-on-linux) and [Linux installation](linux.md). This guide covers installation on the target machine. Running `npm start` for local testing does not configure automatic startup.

Create the owner account (**Create owner account**) when you first open AgentPier, then sign in with a username and password. Over remote access, only your own Tailscale account can create it, and network mode allows it only while no users exist yet and asks for a one-time setup code that the service prints at start and `npm run setup-code` shows on the AgentPier computer ([Login](login.md#einrichtungscode-im-netzwerkmodus)). See [Login](login.md) for session and recovery details. Family members reach the same sign-in as [users](users.md) through your tailnet (any Tailscale account in it) or, in network mode, from your home network; no Tailscale account is bound to the owner beyond creating the owner account.

<a id="ein-befehl-installation-auf-macos"></a>

## One-command installation on macOS

On a native Apple Silicon or Intel Mac running macOS 14 or later:

```sh
curl -fsSL https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases/latest/download/install-agentpier.sh | sh
```

The script runs nothing until it has arrived completely, and its questions (Homebrew,
the administrator password, a taken port, the key vault) use your terminal although the
script itself comes through the pipe. Options go after `sh -s --`, for example
`… | sh -s -- --no-service`. To read the script before running it, download it with
`curl -fsSLO <same address>` and run
`sh install-agentpier.sh`. Releases up to 2.23.0 need that second form where an
administrator password is asked for: piped, their installer cannot ask for the `sudo`
password and skips those packages, and on macOS it sets up Homebrew without asking.

The script first downloads the versioned installer bundle and verifies its SHA-256
checksum. It installs missing prerequisites, including Homebrew through its official
installer when needed. Prompts, Command Line Tools and an administrator password
may be required. Run it as a regular user, without `sudo`; on Apple Silicon, use a
native terminal without Rosetta.

If Homebrew is already installed:

```sh
brew install ranger-marketing-vertriebs-gmbh/tap/agentpier-installer && agentpier-install
```

Both methods use the same setup process. By default, the application is installed
under `~/.local/share/agentpier-app` and private data under
`~/Library/Application Support/AgentPier`. The login service starts AgentPier at
`http://127.0.0.1:4380`; success is reported only after the version health check passes.
Then create users and provider accounts in the UI; coding CLIs can also be installed
there. Remote access is configured separately.

Run `agentpier-install --help` for options. Use `--no-service` to install only the
application; `--install-root` and `--data-dir` override the default paths.
`--port PORT` sets the web port (default 4380); the installer keeps it in the data
directory's `config.json`, and later runs use it without the option.
When the port is taken, for example by another user's AgentPier on the same computer,
the installer never picks a different port on its own. In a terminal it names the
holder (another user's AgentPier, or another process), offers the next free ports and
asks which one to use; Enter takes the first, and a typed port must be free. Without a
terminal it stops with a message that names the conflict and a free port to pass, for
example `--port 4381`.
The corresponding `AGENTPIER_INSTALL_ROOT` and `AGENTPIER_DATA_DIR` environment
variables are also supported. Use absolute, normalized paths without `..`;
the data directory must be outside the application directory.
`--dependencies-only` repairs missing prerequisites only.
`--with-assistants` enables the optional agents and installs their runtime in
advance (see [Managed assistant runtime](#managed-assistant-runtime)).
`--with-agent-browser` installs the managed agent browser (a pinned Chrome for
Testing build, see "Managed agent browser" in [assistant-gateway.md](assistant-gateway.md));
an installer run keeps an installed one at the pinned version. A failed download never
fails the installation; the result reports `agentBrowser.status`. Every installer run
also brings an installed GitHub MCP server for agents to its pinned version and
reports `githubMcp.status`; AgentPier installs that server itself when an agent first
gets GitHub access ([GitHub for agents](assistant-gateway.md#github-for-agents)).
`--with-rea` sets up REA (reverse-engineering tools for the coding CLIs, see
[managed REA](mcp.md#managed-rea)). The installer downloads the pinned Ghidra and JDK
where a download exists (macOS 15 or newer on Apple silicon, Linux x64) and
leaves a request in `<data dir>/rea/settings.json`. REA Core and its MCP server row follow
when AgentPier starts next, because they need its dependencies and the running server;
the REA card in the tools overview then shows the result. On Intel Macs and Linux arm64
there is no Ghidra build, so only Core follows. A failed download never fails the
installation (the result reports `rea.status` as `ready`, `pending`, `failed` or `unavailable`),
and the server start retries the request. Every installer run brings the Ghidra and JDK
of an installed REA to the pinned versions. On an installed REA whose Ghidra was
deliberately left off, `--with-rea` keeps that choice and downloads neither; add Ghidra
in the REA dialog instead.
`--with-craft-anything` sets up Craft Anything, a second analysis tool beside REA (see
[managed Craft Anything](mcp.md#managed-craft-anything)). It downloads nothing itself: it
leaves a request in `<data dir>/craft-anything/settings.json`, and the next server start
installs the pinned Craft Anything, its server row and its skill, with Ghidra and the JDK
(shared with REA, so nothing is downloaded twice) where a Ghidra build exists. The result
reports `craftAnything` as requested or installed. macOS (universal) and Linux x64 and
arm64 are supported; Intel Macs and Linux arm64 get Craft Anything without Ghidra.
`--with-hermes` enables Hermes Agent, the second agent runtime, and installs its pinned
runtime in advance (see [Hermes Agent runtime](#hermes-agent-runtime)). A failed
download never fails the installation; the result reports `hermesRuntime.status`.
`--with-android-devices` requests Android devices: phones on Google's Android Emulator
that agents and coding sessions can use. It downloads nothing itself. It leaves a
request in `<data dir>/devices/settings.json`, and the next server start downloads the
pinned Android Emulator, platform tools and one system image from `dl.google.com`
(about 2.3 GB, 6 GB unpacked) and the scrcpy server (734 KB, Apache License 2.0) from
`github.com`, which redirects to `release-assets.githubusercontent.com`, resumably and
with its progress under **Devices** in the menu. The scrcpy server is
what a device's video view and typing beyond ASCII run on
([Android devices](devices.md#the-scrcpy-server)); a host that reaches Google but not
GitHub gets devices without the two. The option counts as accepting Google's terms for its
components (the Android SDK licence and the terms of the Google APIs system image); the
installer prints their names and addresses, and AgentPier records the acceptance with
its time and the pinned versions. AgentPier redistributes none of these files. Supported
are macOS on Apple silicon and Linux x64 with KVM (see
[Linux](linux.md#optional-android-geräte)); on any other host the result reports
`androidDevices.status` as `unavailable` with the reason, nothing is written and the
installation goes on. Otherwise the status is `requested` or `installed`. Remove the
components, and with them every device, under **Devices** in the menu
([Android devices](devices.md)).

After an interruption, run the same command again. A matching existing setup is
resumed; an AgentPier version that has already been updated is not downgraded.
The installer reports a conflict if it finds an unrelated existing installation,
different data paths, or an occupied port when service installation is requested.
`--no-service` leaves existing services and listeners unchanged. Existing source
installations are not adopted automatically. If a process exits precisely while
acquiring the installation lock, `.setup-recovery.lock` may remain. In that case,
the installer stops and asks for manual inspection. Remove the lock only after
confirming that no setup process is still running; unknown files are not deleted
automatically. Temporary `.current-<UUID>` pointers and staging directories are
preserved during repair because a concurrent application update may still use them.
Leftovers from an interrupted update to a later version do not prevent repair,
provided their structure and ownership are valid.

**Application updates remain under Settings → Operations → Updates.** `brew upgrade` or
`brew uninstall agentpier-installer` affects only the installer package. The running
application, its service and private data remain separate. To stop the service of
an installation using the default path:

```sh
agentpier service stop
```

To remove automatic startup, then delete
`~/Library/LaunchAgents/dev.agentpier.server.plist`. To take this installation's marked
block (`# BEGIN AgentPier <id>` … `# END AgentPier <id>`, see
[the marked block in your SSH config](ssh-access.md#the-marked-block-in-your-ssh-config)) out of `~/.ssh/config`, run the command
with the installation's data folder:

```sh
agentpier ssh-config remove
```

Where `agentpier` is not a command (see
[Commands of a one-command installation](#commands-of-a-one-command-installation)), call
the launcher by its path, for example `"$HOME/.local/share/agentpier-app/bin/agentpier"
service stop`; for custom paths, adjust the application path accordingly. Application releases and private data
are retained; remove data only when explicitly intended.
The Homebrew formula version identifies the installer, not necessarily the
AgentPier version currently running.

## One-command installation on Linux

The same command installs AgentPier on apt-based Linux (Debian, Ubuntu and their
derivatives) on x64 (`x86_64`) and arm64 (`aarch64`), on servers, VMs and desktops alike:

```sh
curl -fsSL https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases/latest/download/install-agentpier.sh | sh
```

The command needs `curl` (`sudo apt-get install curl` on a minimal system). The OpenSSH
client must be 8.9 or newer, so Ubuntu 22.04 and Debian 12 or later are needed. Run it
as your normal user, without `sudo` and not as root; the installer refuses both before
it downloads anything. An `su` or `sudo -u` shell of that user works when lingering can
be enabled (see below): lingering starts the user's systemd user manager, which such a
shell lacks. Only a user without sudo rights, whose lingering stays off, has to run it
in a direct login of that user (SSH or the console).

As on macOS, the script downloads the versioned installer bundle and verifies its
SHA-256 checksum. It then installs missing packages, the release for your architecture
(`agentpier-linux-x64.aprelease` or `agentpier-linux-arm64.aprelease`) and the systemd
user service `dev.agentpier.server.service`, and reports success only after the
version health check passes. The application goes to `~/.local/share/agentpier-app`,
private data to `${XDG_DATA_HOME:-~/.local/share}/agentpier`. `--install-root`,
`--data-dir`, `AGENTPIER_INSTALL_ROOT`, `AGENTPIER_DATA_DIR` and the other options of
the macOS section work the same.

The installer uses `sudo` for exactly three things, and for nothing else:

- missing apt packages (`tmux`, `git`, `openssh-client`, the optional `libgomp1` and
  `libatomic1`, and `curl`, `tar` or `coreutils` when its temporary Node download
  needs them);
- `loginctl enable-linger <user>`, which starts your systemd user manager at boot, so
  that AgentPier runs after a reboot without anyone logging in. When lingering is
  already on, nothing is asked;
- the opt-in [SSH key vault](#optional-ssh-key-vault) offer after a first installation
  (default no).

In a terminal `sudo` may ask for your password; without a terminal it runs as
`sudo -n` and never waits. If lingering cannot be enabled (no sudo rights, a refused
password), the installation still completes. The closing notes then say that
AgentPier runs only while you are logged in and print the exact command for an
administrator: `sudo loginctl enable-linger <user>`. A user without sudo rights needs
`tmux` and `git` installed already (a fresh Debian lacks both); otherwise the installer
stops and names them.

The installer checks the dependencies and the web port before it touches lingering, so
a missing package or a taken port fails without a `sudo` prompt for lingering and
leaves lingering as it was.

The JSON result stays on stdout; the closing notes go to stderr. They name
`http://127.0.0.1:4380` (or the chosen `--port`) and whether AgentPier starts at boot. Without a graphical session
(a headless server) they also explain how to reach it from another device: an SSH
tunnel (`ssh -L 4380:127.0.0.1:4380 <user>@<server>`), or [remote access](remote-access.md)
through Tailscale or network mode, where creating the owner account asks for the
[setup code](#first-setup-in-network-mode-the-setup-code) that
`journalctl --user -u dev.agentpier.server` shows.

Without `apt-get` (Fedora, Arch, Alpine and others) the installer stops and names the
packages to install yourself: install tmux, Git and the OpenSSH client (8.9 or newer,
`openssh-clients` on Fedora) with your package manager, ideally also the optional
`libgomp` and `libatomic` libraries, then rerun with `--skip-dependencies`. On Fedora:
`sudo dnf install tmux git openssh-clients libatomic libgomp`. A fresh Fedora lacks
`libatomic`; without it the pinned Node.js toolchain of MCP packages does not start, and
the installer result shows `"missingLibrary": "libatomic.so.1"` next to
`MCP_PACKAGE_INSTALL_FAILED`. `--skip-dependencies` names missing optional libraries
(with `dnf install` names where dnf is the package manager); install them and rerun the
installer. Without
systemd the installer stops as well; `--no-service` installs without the service, and
you start AgentPier yourself (see [Linux](linux.md)).

Check the result:

```sh
loginctl show-user "$USER" -p Linger
systemctl --user status --no-pager dev.agentpier.server.service
```

To undo the installation, stop and remove the service as described in
[Linux](linux.md#aktualisieren-stoppen-und-entfernen), and turn lingering off again if
you enabled it only for AgentPier:

```sh
loginctl disable-linger "$USER"
```

## Commands of a one-command installation

A one-command installation (macOS or Linux) brings its own Node and has no `npm`:
the operator commands that a source checkout runs as `npm run …` are subcommands of
the launcher `bin/agentpier` in the application folder. The installer links it as
`~/.local/bin/agentpier` (a file of your own there stays untouched) and its closing
notes say how to call it. The installer asks your login shell (`$SHELL`) for its
`PATH`: Ubuntu's `~/.profile` adds `~/.local/bin` already, so a new login shell
finds `agentpier`. Where it is missing, as with zsh on macOS, the installer appends
a block marked `AgentPier` to the profile of your login shell (`~/.zprofile` for
zsh; for bash the first existing `~/.bash_profile`, `~/.bash_login` or
`~/.profile`, otherwise a new `~/.bash_profile`; `~/.profile` for sh). The block
adds `$HOME/.local/bin` to `PATH` only when it is not there yet; a rerun adds it
no second time and leaves the rest of the file unchanged. Run `exec $SHELL -l` to
use `agentpier` in the same terminal right away. `--no-path-change` (for
`agentpier-install`, `setup.sh` and `scripts/install.sh`) leaves your profiles
alone; the installer then prints the line to add, as it does for fish
(`fish_add_path ~/.local/bin`) or when it cannot write the file. A server start of an
update renews the link but never edits a profile; it only logs that line. You can
always call `~/.local/bin/agentpier` or
`~/.local/share/agentpier-app/bin/agentpier` directly.

| Release installation              | Source checkout                  | Purpose                                                                           |
| --------------------------------- | -------------------------------- | --------------------------------------------------------------------------------- |
| `agentpier tailscale`             | `npm run tailscale`              | [Tailscale Serve](remote-access.md)                                               |
| `agentpier service install`       | `npm run service:install`        | install or reload the login service                                               |
| `agentpier service status`/`stop` | `npm run service:status`/`:stop` | service state, stop the web service                                               |
| `agentpier service restart`       | `npm run service:restart`        | restart the installed web service as it is; terminal sessions keep running        |
| `agentpier remote …`              | `npm run remote -- …`            | network mode without Tailscale                                                    |
| `agentpier setup-code`            | `npm run setup-code`             | the owner's one-time setup code                                                   |
| `agentpier vault …`               | `npm run vault -- …`             | the [SSH key vault](#optional-ssh-key-vault) (prints the `sudo` command it needs) |
| `agentpier ssh-config remove`     | `npm run ssh-config:remove`      | remove the block from `~/.ssh/config`                                             |
| `agentpier` or `agentpier start`  | `npm start`                      | start the server in the foreground                                                |

`agentpier --help` lists the commands and `agentpier --version` prints the installed
version; neither starts a server, and an unknown command fails with exit status 2.
AgentPier's pages name the command that fits the installation, for example
**Settings › Remote access** while Tailscale is not set up.

Operator commands print English, or German when the locale (`LC_ALL`, `LC_MESSAGES`,
`LANG`) is German; `AGENTPIER_SCRIPT_LANGUAGE=de` or `en` chooses explicitly.

The service gets a `PATH` of lasting directories only: your shell's directories
except temporary ones (such as the installer's own temporary folder), the bundled Node,
`~/.local/bin`, Homebrew on macOS and the system directories. Every server start of a
release installation also brings the launcher, its link and the service definition up
to that release, so an update repairs an installation made by an older version (a
service `PATH` with the installer's deleted temporary folder, for example); the
service uses the new definition from its next restart. The installation result's
`installedDependencies` lists the packages the installer installed, optional
libraries included.

## Install a versioned release

Coding CLIs can be updated independently of AgentPier releases under **Your tools → Update CLI**. See [CLI updates](cli-updates.md) for details and manual commands.

The following sections describe running from a source checkout. For a versioned installation with immutable releases, a bundled Node runtime and a separate data directory, use the [release installer and exact commands](operations.md#installer-and-exact-commands) instead. Download the `.aprelease` package for your platform from the [official GitHub releases](https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases): `darwin` for macOS or `linux`, with `arm64` or `x64` matching your machine.

The [file explorer](file-explorer.md) uses the file permissions of the user running
the web service. Versioned packages include Koffi and the matching native module;
installation and updates verify these runtime components. No manual system
extension is required. On macOS, strict new-inode operations and ZIP extraction
run only when the native check confirms that the specific destination uses APFS.

`sh scripts/install.sh` does not require `npm ci` in a clean checkout. Missing tmux, Git and OpenSSH client packages are installed by default; Node is downloaded temporarily if needed and is included in the release. Missing download tools (`curl`, `tar`, SHA-256 verification) are also installed when needed. On macOS, Homebrew is used and set up through the [official installer](https://brew.sh) if necessary; Linux uses apt. Prompts and an administrator password can be entered in the terminal. Without a terminal, the Homebrew installer runs non-interactively and requires suitable administrator privileges. On other Linux distributions, install missing packages with the distribution's package manager.

On Linux the installer also adds the OpenMP runtime (`libgomp1`) when the system lacks it. It is optional and never fails an installation: only the agents' [semantic memory search](agents.md#semantic-memory-search) needs it, for the llama.cpp server that embeds notes locally (the pinned build also needs glibc 2.34, or 2.38 on arm64, and OpenSSL 3). Where it could not be installed (no apt, no sudo), the setting says so when it is switched on; install the package and switch it on again.

It likewise adds the atomics runtime (`libatomic1`) when it is missing, as on a fresh Ubuntu 24.04 server: the pinned Node.js toolchain that MCP packages and the OpenClaw assistant runtime use does not start without it. It is optional in the same way; where it could not be installed, install the package yourself.

The installer also checks `ssh -V` and refuses to continue when the OpenSSH client is older than 8.9 or `ssh` is not OpenSSH: coding sessions reach SSH hosts only through their own SSH agent, which needs OpenSSH 8.9 ([SSH accesses](ssh-access.md#plain-ssh-from-coding-sessions)). An old client is never replaced automatically; update it (for example Ubuntu 22.04 or Debian 12 and newer ship 8.9 or later), then rerun the installer. Activating a newer release under **Settings → Operations → Updates** refuses the same way; a rollback does not.

`--skip-dependencies` checks prerequisites without installing host packages. `--install-dependencies` remains available for compatibility. `--service` configures the user web service and waits for its version health check; it also saves a `PATH` of lasting directories (see [Commands of a one-command installation](#commands-of-a-one-command-installation)). The data directory must not be inside a release directory.

To install missing prerequisites for an existing installation from the current checkout without changing releases or session data:

```sh
sh scripts/install.sh --dependencies-only
```

Then restart the AgentPier web service. If `tmux -V` works but the service still reports `spawn tmux ENOENT`, recreate the service configuration with the updated `scripts/service.mjs install` and the same installation and data paths. The release installer guide also covers updates, schema boundaries and rollback.

## 1. Prerequisites on the target machine

- macOS with a regular user account that will also run the CLI sessions.
- Node.js `^24.22.1 || >=26.12.1` (24.22.1+ or 26.12.1+; Node 22, 23 and 25 are not supported) with npm, tmux and Git.
- OpenSSH 8.9 or newer (`ssh -V`). macOS ships a recent enough client.
- Codex, Claude Code and OpenCode may already be installed or can be installed later under **Your tools → Install CLI**.
- Optional: Tailscale, signed in to your own tailnet on both the Mac mini and mobile device.

With Homebrew already configured, the runtime tools can be installed as follows:

```sh
brew install node@24 tmux git
```

Make sure Node and the CLI binaries are on PATH. AgentPier also searches for CLIs in `~/.local/bin`, `~/.opencode/bin`, `/opt/homebrew/bin` and `/usr/local/bin`. Then verify:

```sh
node --version
npm --version
tmux -V
git --version
ssh -V
```

## 2. Set up the project and test locally first

Clone or copy the repository to the Mac mini and run these commands in the project directory:

```sh
git clone https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier.git
cd agent-pier
npm ci
npm run build
npm start
```

Open `http://127.0.0.1:4380` on the Mac mini. Install missing CLIs, including the GitHub CLI `gh`, through **Install CLI** as needed. They are installed on this server inside the AgentPier data directory and verified with `--version`. Then configure CLI accounts under **CLIs and extensions › Accounts** and open a session in a test project. Create a separate profile for each additional account. Add GitHub or Enterprise tokens separately under **Connections › GitHub connections**.

Press `Ctrl+C` to stop the test web service before configuring the persistent service. Running terminal sessions remain in tmux.

## 3. Optionally choose a data directory

By default, the project uses `.data/`. To use a separate location, set this before running the following setup commands:

```sh
export AGENTPIER_DATA_DIR="$HOME/Library/Application Support/AgentPier"
```

Use the same value for startup, service installation and Tailscale setup. Do not share existing data between multiple running instances. A different data directory starts a separate workspace.

Optional explorer limits are configured in `config.json` under `files.limits`.
AgentPier reads and validates them at startup; unknown keys, non-positive values
and integers outside the safe range prevent startup. Stop the web service before
changing them, then restart it. There are no separate environment variables or
settings fields for these limits. Values, defaults and retention periods are listed
in the [file explorer guide](file-explorer.md#limits-and-retention).

## 4. Optional: persistent macOS service

Run these commands only on the intended target machine, after the local test:

```sh
npm run service:install
npm run service:status
```

Installation writes only the AgentPier LaunchAgent at `~/Library/LaunchAgents/dev.agentpier.server.plist`. It starts the web service when the user logs in and restarts it after a crash. The service runs under that user account; it is not a system service that starts before login.

The plist saves the Node path, project and data directories, and PATH at installation time. Run `npm run service:install` again after moving the project or upgrading Node. Your CLI sessions survive a web service restart. A machine restart or crash, however, ends all CLI processes. On the next startup—after login on macOS, since the LaunchAgent starts only then—AgentPier automatically resumes interrupted sessions with their own conversations if **Resume interrupted sessions automatically** is enabled under **Settings › General** (on by default). Responses and processes running at the time of interruption are lost; sessions stopped by the user remain stopped. A session with a waiting or running [Reload & resume](session-reload.md) is relaunched by that reload instead, exactly once.

## 5. Optional: private remote access

There are two supported ways to access AgentPier from another device: [Tailscale Serve](remote-access.md#weg-a-tailscale-serve) with HTTPS in your own tailnet, or [network mode without Tailscale](remote-access.md#weg-b-netzwerkmodus-ohne-tailscale), which can also be enabled headlessly with `npm run remote` (`agentpier remote` in a [one-command installation](#commands-of-a-one-command-installation)) and is protected only by login. Over Tailscale, every member of your tailnet reaches the sign-in page, and the AgentPier login (the owner or a [user](login.md#benutzer) the owner created) decides who they are. Over Tailscale Serve, AgentPier's pages and its previews answer only devices signed in to your tailnet as a user: tagged devices and Tailscale Funnel get `403`. The machine paths, the [MCP endpoint](mcp.md#prepare-the-connection) and [agent hooks](assistant-workflows.md#agent-hooks), also serve tagged devices, such as a build or monitoring server, because they carry their own credentials (an MCP grant, a hook secret); Funnel stays refused there too. The [remote access guide](remote-access.md) provides exact commands for both. To disable your Tailscale exposure when removing the service, use `tailscale serve --https=8443 off` as described below.

### First setup in network mode: the setup code

If you turn on network mode before the owner account exists, for example on a machine
you reach only over the network, the **Create owner account** form asks for a one-time
**Setup code** in addition to username and password. It proves that you have access to
the AgentPier computer; every device on the network reaches the form. The code appears
on that computer:

- `npm run remote -- enable --accept-plain-http` and `npm run service:install` print it
  (`agentpier remote enable --accept-plain-http` and `agentpier service install` in a
  [one-command installation](#commands-of-a-one-command-installation))
  while no owner exists and network mode is on;
- the service prints it at every start in that state: in the terminal with `npm start`,
  in `server.log` in the data directory for the macOS service, and in
  `journalctl --user -u dev.agentpier.server` for the Linux service;
- `npm run setup-code` (`agentpier setup-code` in a one-command installation) prints it
  again at any time (run it in the AgentPier folder as
  the user the service runs as, with the same `AGENTPIER_DATA_DIR` if you set one). It
  needs no restart;
- the file `login/setup-code` in the data directory holds it, readable only by that user.

Opening `http://127.0.0.1:4380` on the AgentPier computer itself (also through an SSH
tunnel) and your own Tailscale account need no code, and an installation that never
turns on network mode never sees one. The code is deleted once the owner account
exists. See [Login](login.md#einrichtungscode-im-netzwerkmodus).

A reverse proxy in front of AgentPier must pass WebSocket upgrades (the `Upgrade` and `Connection` headers) for both the terminal sockets (`/api/sessions/<id>/terminal`) and the live channel `/api/live`. Without them the terminals do not connect, and the app falls back to polling for live data, only while its tab is visible (see [architecture](architecture.md#live-channel)).

## 6. Updating

**Settings → Operations → Updates → Update channel** defaults to **Stable**, which offers only
stable releases. **Preview** also offers release candidates such as `2.1.0-rc.1`
so that new versions can be tested before their stable release. The selection
applies to the entire AgentPier installation and persists across restarts.
Preview also includes stable releases: for example, `2.1.0` supersedes
`2.1.0-rc.2`. Switching back to Stable does not install an older version; an
installed RC stays active until a newer stable version is offered. Already staged
versions remain available for explicit activation until you delete them. If a custom source is configured
through `AGENTPIER_RELEASE_CHANNEL`, the update source is managed on the server.

For a versioned installation, check for a new version under **Settings → Operations → Updates**, download the package, then activate it. For an offered or already staged update, the app displays the GitHub release notes for that specific version. Notes load separately; missing notes or an unreachable GitHub do not prevent the update. Custom update sources do not display potentially unrelated official release notes. Packages come from the [official GitHub releases](https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases) by default; a custom source can be set with `AGENTPIER_RELEASE_CHANNEL`. Downloads are verified with SHA-256. If the new version fails to start, the previous version is reactivated. CLI sessions survive a web service restart. **Delete** on a staged version's card removes its package after confirmation, for example an RC you no longer want to test; that version can then no longer be activated until it is downloaded again. It uses the same checks as **Delete old versions**: a staged version that a running process uses, or any version during activation, rollback or session migration, is kept.

A versioned release brings its own Node, so activating a new version also switches to the Node runtime bundled with it. A source checkout runs on the host's Node: check `node --version` before you update, and upgrade a Node outside the supported range `^24.22.1 || >=26.12.1` first (for example `brew install node@24`; Node 22 is no longer supported). `npm run service:install` then points the service at the Node that runs it.

For a source checkout, update the repository files, then run:

```sh
npm ci
npm run build
npm test
npm run service:install
```

Data in `.data/` or your custom data directory is retained. Create a host backup under **Settings → Operations → Backups** before migrations; [docs/backups.md](backups.md) describes what it holds, the archive format and how to restore it into a new data directory. OAuth and Keychain logins may be tied to the individual Mac; sign in again on the Mac mini instead of copying Keychain files from a MacBook.

### Sign-in changes in 2.18

No action is needed; signed-in browsers stay signed in.

- **Session cookie.** Over HTTPS (Tailscale Serve) the session cookie is now called
  `__Host-agentpier_session`. A session from an earlier version is still accepted and
  moves to the new name on its next request. On `127.0.0.1` and in network mode the
  name stays `agentpier_session`. After a downgrade, a browser that already moved
  signs in once more over HTTPS.
- **Two sessions in one browser.** A request that carries two different valid sessions
  now counts as signed out and shows the sign-in; signing in or out ends every session
  that browser presented.
- **Sign-in limits in network mode.** Besides ten attempts per minute and address, all
  network addresses together share sixty per minute. The AgentPier computer itself and
  Tailscale count separately.
- **Owner setup in network mode.** A fresh installation asks for the
  [setup code](#first-setup-in-network-mode-the-setup-code). Existing installations
  with an owner are not affected; after removing `login/auth.json` in network mode
  without users, the new owner needs the code too.
- **Previews.** After signing in from a preview link you return to the preview only
  while it is still open.
- **Activity log.** Sign-ins, failed sign-ins, lockouts, sign-outs and the owner setup
  appear under **Settings → Operations → Activity log** (`login.*`).

### Claude Code and Codex in the sandbox (2.18)

No action is needed for most installations. This is what changes, on macOS only
unless noted:

- **Managed Claude Code logins move from the keychain to the account folder.** On the
  first start after the update, AgentPier copies the login of each managed Claude Code
  account from its macOS keychain item to
  `<data dir>/profiles/<account>/claude/.credentials.json` (mode 0600) and then deletes
  the item. From then on every session of the account, sandboxed or not, reads that
  file. The file is not encrypted at rest, like Codex's `auth.json` beside it; a backup
  with credentials now includes it.
- **Accounts with running sessions move later.** An account is moved only while none of
  its sessions is running, so sessions that survive the update keep working. Until
  then it stays on the keychain, where a sandbox cannot read it: the launch dialog
  says so and AgentPier refuses to start a sandboxed session of that account (it
  would start signed out), unless the account signs in otherwise (an API key set in
  AgentPier, a provider connection, its own `settings.json`). Stop the account's
  sessions once and start a new one.
- **Local Claude accounts are not moved.** The CLI's own profile (`~/.claude`) keeps
  its keychain login. A sandboxed session of it starts signed out, as the launch
  dialog says; use an account with a separate profile.
- **After a downgrade.** An older version runs Claude Code without the stand-in. It
  still finds the file while the keychain has no item, and puts the login back into
  the keychain when it next refreshes the token. If an account shows as signed out
  after a downgrade, sign in again.
- **Sandboxed Codex sessions** on macOS now get `SSL_CERT_FILE=/etc/ssl/cert.pem`
  unless `SSL_CERT_FILE` or `CODEX_CA_CERTIFICATE` is already set for AgentPier. A CA
  that exists only in the keychain is not trusted there. `CODEX_CA_CERTIFICATE` set
  for AgentPier now reaches every session, like `SSL_CERT_FILE`, and a sandboxed
  Codex session may read the file either one names.
- **nono (macOS and Linux).** Existing installations keep their nono version. Update it under **CLIs and
  extensions › Installation**; 0.80 and 0.81 carry security fixes.
- **Reload sandboxed sessions after the update (macOS and Linux).** A session now
  keeps its launch, hook and report files in a folder of its own
  (`<data dir>/native-sessions/<session id>/`, `<data dir>/requests/<session id>/`)
  and a sandboxed session is granted only that, and of its project's AgentBus folder
  only its own plugin folder. Sessions that were running during the update keep
  working with their old files and their old, wider grants; **Reload & resume**
  moves each to the new folders. A sandboxed session that was started before this
  version has no confirmed conversation (its sandbox denied `ps`, so its hooks wrote
  no binding receipt) and its reload is refused: stop it and start a new session
  instead. Sessions started with this version get the receipt from the server and
  reload normally. Nothing has to be migrated by hand, and unsandboxed sessions need
  no reload.
- **Sandboxed sessions across later updates.** A sandboxed session started with this
  version may read the install root's `releases/` folder (code and runtimes only),
  so its question and approval relay keeps working after the next update activates
  another release. A sandboxed session started before this version cannot read the
  new release; after updating, stop it and start a new one
  ([details](sandbox.md#sandboxed-sessions-across-updates)).
- **Managed Claude accounts in a sandbox** now read the extension folders shared
  with `~/.claude` (`skills`, `agents`, `commands`, `plugins`; read-only). Sandbox profiles need no entry for `~/.claude` for the
  session's hooks to run.
- **Managed Codex and OpenCode accounts in a sandbox** now read the extension folders
  shared with `~/.codex` (`skills`, `agents`, `commands`, `plugins`,
  `.tmp/marketplaces`) and `~/.config/opencode` (`skills`, `agents`, `commands`,
  `plugins`, `plugin`), read-only. Before, a sandboxed session of a managed Codex
  account ended at start ("The native Codex request backend stopped unexpectedly.")
  unless the sandbox profile granted `~/.codex` itself. A profile entry for
  `~/.codex` that was added only for this can be removed: without it the session no
  longer reads the login, history and sessions of the CLI's own profile.
- **Managed OpenCode accounts in a sandbox (after 2.18.0).** In 2.18.0 nono refused
  every sandboxed session of an OpenCode account with a separate profile ("Refusing
  to grant … overlaps protected nono state root"), because the account's
  `XDG_STATE_HOME` lies in the granted account folder. They start now: nono no
  longer gets the account's XDG folders, and the session does. Such a session keeps
  its npm cache in `<data dir>/profiles/<account>/cache/npm` instead of `~/.npm`,
  and its chat binding, activity and streamed replies work, which needed a plugin
  that did not load in a sandbox. Nothing is moved and nothing has to be done. A
  refused launch may have left an empty `config/nono` folder in the account folder;
  it is not used and can be deleted. A sandbox profile that uses `$XDG_…` in its
  paths gets the server user's folders for every account
  ([details](sandbox.md#nonos-own-folders)).
- **A standalone Codex install in a sandbox** (`~/.local/bin/codex`, linked into
  `~/.codex/packages/standalone`) now reads the release folder its executable lies
  in, read-only, so `codex-package.json` and the code-mode host are no longer denied.
  Nothing else of `~/.codex` is granted.
- **Reload & resume keeps the model Claude Code displays** ("Fable 5.2", a model
  chosen with `/model` just before). A name AgentPier cannot map no longer blocks
  the reload: the session resumes with the model it was launched with, and the
  dialog says so ([details](session-reload.md#model-verification)).
- **Chat context window of Claude sessions.** Fable 5.2 and Haiku 5.5 are shown
  with their 1M window, Opus 4.6 and Sonnet 4.6 with 200K unless started as `[1m]`,
  and a Claude model AgentPier has no window for shows its usage without a
  percentage instead of one of an assumed 200K
  ([details](chat-observability.md#context-measurements)).
- **Sandbox profiles without a `workdir` level** (nono's built-in `default` is one)
  now start the session in its folder with read access to it. Before, nono started
  the CLI in `/`. Writes to the folder still need a `workdir` level of `readwrite`
  in the profile ([details](sandbox.md#what-can-be-sandboxed)).
- **Repositories with their own git filters in sandboxed sessions.** In a repository
  a sandboxed session works in, AgentPier's own git calls (the **Changes** tab,
  worktrees, pipelines) run a filter the repository's own config defines inside that
  session's sandbox profile. Git LFS as `git lfs install` sets it up is unaffected.
  A filter such as `git-crypt` or `nbstripout` must be runnable under the profile,
  or its files show as modified, or the **Changes** tab reports git's error
  ([details](sandbox.md#known-limitations), item 9).
- **Per-session folders after a downgrade.** An older version does not look into
  them: sessions started or reloaded on this version lose their chat binding and
  approval relay there until they are reloaded once more.

Details: [What Claude Code, Codex and OpenCode need in a sandbox](sandbox.md#what-claude-code-and-codex-need-in-a-sandbox).

### Upgrading from 1.x

AgentPier 2.0 keeps the data schema of 1.28, so the update itself needs no
migration step. A few changes need one action from you or change what you can roll
back to:

- **Take a backup before you update** if you might go back to 1.28.x. Backups made
  by 2.0 use [archive format 2](backups.md#archive-format), which 1.28.x cannot
  restore. 2.0 still restores backups made by 1.x.
- **Codex MCP logins.** Managed Codex accounts now keep MCP OAuth tokens in their own
  profile instead of the macOS keychain. Sign in once more to each OAuth MCP server
  you used from a managed Codex account, under **Connections › MCP servers** (see
  [Central MCP servers](mcp.md#central-mcp-servers-in-the-coding-clis)).
- **Lead agents instruct their members without approval.** Questions and tasks from
  a lead to its team members run without an approval prompt, and each member uses
  its own capabilities for them. Check your members' shell access and MCP servers
  after the update; see [Teams](agents.md#teams-asks-and-tasks).
- **Settings moved.** Navigation and **Sign out** are in the sidebar **Menu**, grouped
  into **Work** and **Set up**. **Connections** holds model access, services for
  agents, MCP servers, SSH/SFTP accesses, secrets and GitHub connections; **CLIs and
  extensions** holds installation, native CLI accounts, extensions and AgentPier as
  MCP; **Agents › Runtime** holds the agent service; Settings has the tabs **General**,
  **App and notifications**, **Users**, **Remote access** and **Operations**. Agent
  settings have the tabs **Overview**, **Identity**, **Capabilities**, **Access**,
  **Team**, **Automation** and **Channels**. Old links and bookmarks still open the
  right page.
- **Backups capture less of the CLI profiles.** Profiles are copied by
  [allowlist](backups.md#cli-profile-allowlists), histories (AgentPier's sessions,
  chats and AgentBus messages, and CLI conversation histories) only encrypted into
  backups with a passphrase, and restored hook scripts need `chmod +x` again.
  `node scripts/operations.mjs backup` without `--with-credentials` leaves out all
  histories.
- **Removed HTTP routes.** `POST /api/accounts/:id/extensions/mcp` and
  `DELETE /api/accounts/:id/extensions/mcp/:name` are gone; scripts use
  `/api/mcp-servers` instead.

After 2.0.0, the 1.x line receives no further fixes, including security fixes.

Going back to 1.x under **Settings → Operations → Updates** is not possible: from
2.5.x on, activation and rollback refuse every release before 2.5.0, because those
releases cannot find the tmux sessions started since the update (see
[Operations](operations.md)). To return to 1.28.x, install it again and restore a
backup taken with 1.x before the update.

## Optional: SSH key vault

Sessions and agents run as your user and can read AgentPier's managed SSH private
keys, SFTP passwords, email account passwords, the API tokens of Plane connections,
Telegram channels and talk mode's voice, the tokens of GitHub connections and the API
keys of provider connections. The optional [SSH key vault](ssh-access.md#ssh-key-vault)
moves them to a LaunchDaemon under its own system user (`_agentpier-vault`) that only
signs with the keys, signs in to SFTP and mail servers itself and sends the requests that need
a token or key itself. It needs administrator rights once. A first installation run in a terminal asks
at its end whether to set it up now (default no) and runs the command below on yes;
sudo asks for your password there. After a successful setup the installer restarts
AgentPier so it uses the vault right away. A no, a cancelled sudo or a failed vault setup
leaves AgentPier installed. Updates and runs without a terminal never ask, and
`AGENTPIER_NO_VAULT_PROMPT=1` turns the question off. Later, copy the command from
**Connections › SSH/SFTP accesses › Keys › Set up vault**; for an installation with
the default paths it has this form (the dialog names the exact release folder):

```sh
sudo "$HOME/.local/share/agentpier-app/current/bin/node" "$HOME/.local/share/agentpier-app/current/scripts/vault.mjs" install --user "$USER" --data-dir "$HOME/Library/Application Support/AgentPier"
```

While AgentPier runs as its login service, the dialog's command ends with
`&& "$HOME/.local/share/agentpier-app/bin/agentpier" service restart`: after a
successful install it restarts AgentPier as you, without `sudo`, and running sessions
keep going. In a source checkout, `npm run vault -- install --user "$USER" --data-dir <data directory>`
prints the same command with full paths, without the restart. Then restart AgentPier
yourself, which moves the keys, SFTP and email passwords, API tokens and provider keys
into the vault. The service is
`/Library/LaunchDaemons/dev.agentpier.vault.plist`, its code and Node are in
`/Library/PrivilegedHelperTools/dev.agentpier.vault/`, keys, passwords, tokens and the
audit log in `/var/db/agentpier-vault/`, and its log is `/var/log/dev.agentpier.vault.log`.

AgentPier updates leave the vault alone. When the SSH settings say that the vault is
older than AgentPier needs, run the install command again; it keeps the keys,
passwords and tokens. Then restart AgentPier (the notice's command does that where it
can), so that it moves the SFTP password files,
API tokens, provider keys, MCP header values, MCP OAuth logins and email password files
that a vault older than that could not take (provider keys need vault protocol 5, MCP
header values protocol 7, MCP OAuth logins protocol 8, email passwords protocol 9);
until the restart, the SSH settings count those files as
not in the key vault, mark their hosts **Needs attention** and count the tokens as
readable files. After the restart, reload sessions started before it: until then they
keep the provider key in their environment
([provider keys in the vault](ssh-access.md#provider-keys-in-the-vault)). The update
that brings vault protocol 10 always needs the install command again: from then on
the vault answers only requests with this installation's
[access key](ssh-access.md#the-vault-access-key), and until you run it the vault keeps working as before. This step needs no restart: reload the SSH settings page after the command, and AgentPier sends the key from its next vault request on. To go back to
an older AgentPier release, export the vault first and start the current release once,
so that it writes the tokens and keys back to their stores; an older release cannot
read tokens or keys from the vault and sees a moved provider key as "no key"
([HTTP tokens in the vault](ssh-access.md#http-tokens-in-the-vault)), and a release
before protocol 10 is refused by a protocol-10 vault altogether. Before moving the data directory to another folder or
Mac, or before removing AgentPier, export the keys, passwords and tokens back to files with the
command the SSH settings show under
**Export keys, passwords and API tokens back to files**
(`sudo <node> <install>/scripts/vault.mjs export --data-dir <data directory>`); `remove`
then takes the vault off the Mac. See
[status, update, export and removal](ssh-access.md#status-update-export-and-removal).

## Stop and remove

```sh
npm run service:stop
```

This stops only the web service. If CLI sessions should also end, stop those sessions explicitly in the UI first.

To remove automatic startup completely after stopping the service:

```sh
rm "$HOME/Library/LaunchAgents/dev.agentpier.server.plist"
```

AgentPier keeps one marked block per data folder at the top of `~/.ssh/config` once a
session has had an SSH alias ([details](ssh-access.md#the-marked-block-in-your-ssh-config)).
It applies only inside AgentPier sessions; to remove this
installation's block and leave every other line, and other installations' blocks, as
they are, run the command below. `AGENTPIER_DATA_DIR` must name the service's data
folder when it uses its own; otherwise the command looks at `.data/` in the checkout
and reports that there is no AgentPier block:

```sh
npm run ssh-config:remove
```

Before its first change AgentPier saved your previous file as
`~/.ssh/config.agentpier-backup`; removal keeps that copy, delete it yourself when you no
longer need it. A `~/.ssh/config` that AgentPier created is deleted when its last block
goes; `~/.ssh` stays.

Disable your Tailscale exposure separately, using the port you actually configured:

```sh
tailscale serve --https=8443 off
```

Do not use `tailscale serve reset` if other exposures exist. Remove the project directory and profile data only if they are no longer needed.

With the [SSH key vault](#optional-ssh-key-vault) set up, the keys, SFTP and email
passwords and API tokens are not in the data directory: export them first if you still need them, then remove
the vault (`sudo <node> <install>/scripts/vault.mjs remove`, which refuses while an
instance is enrolled).

<a id="remove-old-versions"></a>

### Delete old versions

Under **Settings → Operations → Updates → Delete old versions**, older versions can be deleted individually or together. The confirmation lists the exact selection. Deleted versions are no longer available for rollback.

The active version, versions newer than the active one and versions with running processes are retained. A newer staged version is deleted from its own card (see above). A newer version without a staging receipt, for example one installed outside the Updates page, is never deleted here. Orphaned processes (see below) no longer block deleting a version. If the existing `ps` process check cannot run reliably, nothing is deleted. Cleanup is locked during activation, rollback or session migration. It does not change session data or profiles.

A process that only runs a version's bundled Node, without an AgentPier entry point (terminal launcher, MCP servers, hooks, Gateway or server), and whose parent has exited, is listed under **Orphaned processes** instead of keeping the version. So is such a process in a test session that another data directory under the system temp folder left behind, for example a terminal launcher from a source checkout and its children. Such processes are usually left-over tests or scripts. **Stop processes** is offered only for versions older than the active one and ends exactly the listed processes after confirmation (SIGTERM, then SIGKILL for one that ignores it) and records the action in the audit log. A Node process from the version that still has a parent, or any process running an AgentPier script, keeps the version as before.

#### Migrate sessions

For a version with running processes, **Show sessions** lists the AgentPier sessions holding it and their status: ready, busy, unknown, reloading or not reloadable. **Migrate sessions and delete version** reloads each session onto the active version using [Reload & resume](session-reload.md), then deletes the old version once the last session has migrated. Busy sessions migrate only after their current step finishes; sessions with an unknown state wait until the CLI is visibly ready. **Migrate now and delete** immediately restarts all sessions after confirmation, interrupting ongoing work. A running migration can be cancelled; reloads already initiated continue independently, and the version is retained.

A session also holds a version when its CLI runs a process of that version while the session itself already runs a newer one, for example an MCP server it started from a configuration written before the update; it is listed and migrated like the others. Sessions that cannot be reloaded—pipeline, login, shell or unverified sessions—must be stopped manually. Processes outside a session, such as a running pipeline supervisor or release helper, block migration and are listed with their paths. Node processes that use only the version's Node binary do not block migration; they are checked again afterwards. If processes still use the version after migration, it is retained and the operation reports the remaining references.

When activating a staged version, the confirmation offers **Move running sessions to the new version afterwards**. Migration begins only after the new version passes its health check and does not interrupt work. If activation fails or is rolled back, no migration takes place.

### Managed assistant runtime

The assistant service is optional and off initially: until the owner turns on
**Enable agents** (under **Agents**, or **Agents › Runtime › Function**), nothing is created, downloaded or started. Installations that
already used agents before this switch existed come back enabled. Enabling it provisions a
private OpenClaw 2026.12.26 installation and Node 26.15.1 under the data directory's
`assistants/runtimes/` directory. AgentPier itself retains its supported Node range `^24.22.1 || >=26.12.1`.
Downloads are checked against pinned official Node checksums and npm package
integrity before activation. Failed staging preserves the previously selected runtime.
The release package includes the installer; no global OpenClaw or second daemon is
required. The runtime's dependencies are installed with lifecycle scripts disabled;
optional tools needing native builds are not qualified.

Provisioning paths:

- `agentpier-install --with-assistants` (or `scripts/install.sh … --with-assistants`)
  enables assistants and installs the runtime before the service starts. The
  installer, rerun on an installation with assistants enabled, provisions the
  runtime as well. A failed download never fails the AgentPier installation; the
  result reports `assistantRuntime.status: "failed"` with a code, and the runtime is
  installed on the first assistant start.
- After an AgentPier update, an installation with assistants enabled prepares the
  runtime the new version ships in the background through the same staging path
  and installation lock. AgentPier starts without waiting; the selection is not
  changed. Activation stays an owner action under **Agents › Runtime › OpenClaw updates**. With
  assistants disabled, nothing is downloaded.

Downloads are aborted only after 30 seconds without data, not after a total
duration, so slow links complete. Interrupted transfers and server errors are
retried up to three times with growing pauses (1, 2, 4 seconds); a retry resumes
with an HTTP range request only when the server sent a strong ETag or a
Last-Modified date, and otherwise starts again from the beginning. A GitHub rate
limit (403 or 429 with `Retry-After`, or an exhausted quota with
`x-ratelimit-remaining: 0`) is retried after the wait it names while all such waits
add up to at most 60 seconds; a longer wait fails at once and names the limit. The
update check (the channel manifest and the preview release list) never waits: it
reports a rate limit at once. The small
release channel manifest is retried once; a stalled channel reports
`DOWNLOAD_IDLE_TIMEOUT`. AgentPier's own release
downloads use the same rules.

Proxies: run the installer in a shell where `HTTPS_PROXY`/`HTTP_PROXY` (either
case), `NO_PROXY`/`no_proxy` and, for a company CA, `NODE_EXTRA_CA_CERTS` are set.
No manual service edits are needed. `uv` (used for PyPI MCP packages) does not read
`NODE_EXTRA_CA_CERTS` itself; for each uv run AgentPier writes a private bundle of
Node's built-in root certificates plus the certificates in that file and passes it
as `SSL_CERT_FILE`, so PyPI previews and installs trust the same CA as npm. The
bundle is readable only by your user and is deleted with the run's work folder. An
unreadable file (or one without a PEM certificate) is skipped with a log line, and
uv then uses its own roots. The bundle does not contain the operating system's
certificate store, even if Node itself was started with `--use-system-ca`; a CA that
Node trusts only from that store must also be listed in `NODE_EXTRA_CA_CERTS` to
reach uv:

- The installer writes exactly these variables, plus `NODE_USE_ENV_PROXY=1`, into
  the launchd `EnvironmentVariables` or the systemd `Environment=` lines. No other
  variable of the shell is persisted. Rerunning the installer with changed proxy
  settings updates the service; a rerun from a shell without proxy variables keeps
  the settings the service already has.
- AgentPier passes the same set to `npm ci` and to the assistant Gateway, and,
  as the bundle above, to `uv`.
- `localhost`, `127.0.0.1`, `::1` and `[::1]` are always added to `NO_PROXY` and
  `no_proxy`, so health checks and the Gateway connection never use the proxy.
- Node's built-in `fetch` honours the proxy on Node 22.21+ or 24+; every Node in the supported range
  qualifies (Node 23 and Node 22 before 22.21 do not, and neither is supported). The release bundles a suitable Node; if
  AgentPier runs on another Node while a proxy is set, downloads fail at once with
  `PROXY_REQUIRES_NEWER_NODE` instead of bypassing the proxy. When a proxy is set,
  the installer does not use such a system Node; it downloads its own pinned Node
  instead.
- Behaviour change: this also applies to AgentPier's own self-update downloads.
  An installation that runs on Node 22.13 to 22.20 behind a proxy now stops an
  update download with `PROXY_REQUIRES_NEWER_NODE` instead of trying a direct
  connection. Upgrade the Node that runs AgentPier to the supported range `^24.22.1 || >=26.12.1`.

**The update to OpenClaw 2026.12.26 cannot be undone once committed.** Activation
runs OpenClaw's own data migration before the agents start (status "Migrating
data"; a migration still running after 10 minutes is stopped, and the activation
rolls back). It keeps the database schemas of 2026.12.18, but OpenClaw 2026.12.26 no
longer dreams by itself and deletes the working data of earlier nights; the notes, the
diary and `MEMORY.md` stay, and AgentPier dreams for its agents from then on
([Dreaming](agents.md#dreaming)). If
activation fails before the update is committed, AgentPier rolls back to the
snapshot it took beforehand. After commit, neither **Agents › Runtime** nor an older
AgentPier can return the agent service to 2026.12.18. Create a host backup under
**Settings → Operations → Backups** before you activate 2026.12.26.

AgentPier supports only the OpenClaw version it pins and rolls back only to the one
before it (2026.12.18). An installation whose agents still run an older OpenClaw
starts no agents after the AgentPier update until the owner activates 2026.12.26
under **Agents › Runtime**; that activation runs every migration in between in one
pass.

For isolated diagnostics, the same installer is available as
`node scripts/install-assistant-runtime.mjs --data-dir /absolute/disposable/path`.
This installs the runtime only; it does not enable or start a service.

### Hermes Agent runtime

Hermes Agent is off until the owner opts in: the **Hermes Agent** switch under
**Agents › Runtime**, `--with-hermes`, or `PUT /api/assistant-runtime/hermes`. New
agents can then choose it as their runtime
([Choose the runtime](agents.md#choose-the-runtime)). AgentPier
installs a pinned Hermes release (`v1.1.2`, by its commit) into
`<data dir>/assistants/hermes/runtimes/`, about 800 MB: the checksum-verified source
archive, a pinned `uv` and the Python 3.14 that uv installs there, and the locked
Python environment, whose browser engine drives the agents' Chromium. No system Python, Homebrew Python or global `uv` is needed or
used, and nothing is written to `~/.hermes` or `~/.local/bin`. Proxy settings apply as
for the other downloads. A rerun of the installer with Hermes enabled, and every
AgentPier start after an update that pins another release, stages the new runtime in
the background; details are in
[assistant runtime updates](assistant-runtime-updates.md#hermes-agent-runtime).

### Toolchains for MCP server packages

AgentPier installs MCP server packages from npm and PyPI with its own pinned
toolchains under the data directory's `toolchains/` directory: Node 26.15.1 with npm
11.21.3, uv 0.12.21 and CPython 3.14.7 (python-build-standalone 20260929). They are
separate from the agents' OpenClaw runtime and need no agents. Every archive is
checked against a SHA-256 pinned in AgentPier before it is unpacked. AgentPier
unpacks the verified CPython archive itself and records the toolchain folder in
CPython's build configuration (sysconfig); uv never downloads Python. Nothing is
installed globally, and your own npm, pip or uv configuration is never read.

PyPI packages without a usable wheel are built from source only when the owner allows
it for that package; the build uses the system compilers `cc` and `c++` (on macOS the
Xcode command line tools, on Linux a C compiler such as `build-essential`).

The installer provisions both toolchains; a failed download never fails the
installation (the result reports `toolchains.<kind>.status: "failed"` with a code),
and the first package install retries. After an AgentPier update with new pins, the
new toolchains are prepared in the background. Supported: macOS and Linux (glibc) on
arm64 and x64; other hosts report `MCP_PACKAGE_TOOLCHAIN_UNAVAILABLE`.

A toolchain that fails verification is never repaired automatically; package
installs report `MCP_PACKAGE_TOOLCHAIN_UNAVAILABLE`. Delete the affected folder under
`<data>/toolchains/` (for example `node-v26.15.1-linux-x64`) and AgentPier reinstalls it
on next use.

A packaged server keeps running on the toolchain it was installed with. After an
update that moves a pin, for example the Node security release 26.15.1, new
installs, updates and **Reinstall** use the new toolchain; reinstall an existing
packaged server to move it there. Once no packaged MCP server and no running install
uses an older toolchain version, AgentPier removes its folder (at start, after each
install, after a server is removed and after a server switches back to an own
command); the current pins always stay.
How packages are installed: [MCP](mcp.md#installing-a-server-package).

### Assistant qualification in a source checkout

The optional assistant service is configured under **Agents › Runtime**;
create agents under **Agents** in the sidebar menu, then use their direct sidebar chats. Agents use
the model connections and ChatGPT accounts configured in AgentPier (OpenRouter,
Ollama, llama.cpp, generic and Azure OpenAI-compatible endpoints; see
[model connections](assistant-model-connections.md)).
For an isolated runtime probe, use
`node scripts/verify-assistant-runtime.mjs --data-dir /absolute/empty-directory`.
See [Assistant Gateway](assistant-gateway.md#implemented-foundation)
for recovery behavior and current capability limits. Do not use live application
data for this probe.
