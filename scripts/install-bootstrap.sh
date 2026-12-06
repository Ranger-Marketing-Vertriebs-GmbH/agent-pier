#!/bin/sh
validate_installer_options() {
  INSTALLER_SKIP=0 INSTALLER_EXPLICIT=0 INSTALLER_ONLY=0 INSTALLER_RELEASE=0
  INSTALLER_ROOT= INSTALLER_DATA=
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --skip-dependencies) INSTALLER_SKIP=1;;
      --install-dependencies) INSTALLER_EXPLICIT=1;;
      --dependencies-only) INSTALLER_ONLY=1;;
      --no-path-change) ;;
      --service|--resume|--with-assistants|--with-agent-browser|--with-rea|--with-craft-anything|--with-hermes|--with-android-devices) INSTALLER_RELEASE=1;;
      --archive|--install-root|--data-dir|--channel|--initial-channel|--port)
        [ "$#" -gt 1 ] && [ -n "$2" ] || { echo 'Missing installer option value.' >&2; return 1; }
        case "$2" in --*) echo 'Missing installer option value.' >&2; return 1;; esac
        case "$1" in --install-root) INSTALLER_ROOT=$2;; --data-dir) INSTALLER_DATA=$2;; esac
        INSTALLER_RELEASE=1
        shift
        ;;
      *) echo 'Invalid installer option.' >&2; return 1;;
    esac
    shift
  done
  if [ "$INSTALLER_SKIP" = 1 ] && { [ "$INSTALLER_EXPLICIT" = 1 ] || [ "$INSTALLER_ONLY" = 1 ]; }; then
    echo '--skip-dependencies cannot be combined with dependency installation options.' >&2
    return 1
  fi
  if [ "$INSTALLER_ONLY" = 1 ]; then
    [ "$INSTALLER_RELEASE" = 0 ] || { echo '--dependencies-only cannot be combined with release or service options.' >&2; return 1; }
  else
    case "$INSTALLER_ROOT" in /*) ;; *) echo 'Absolute --install-root and --data-dir paths are required.' >&2; return 1;; esac
    case "$INSTALLER_DATA" in /*) ;; *) echo 'Absolute --install-root and --data-dir paths are required.' >&2; return 1;; esac
  fi
}

validate_setup_options() {
  SETUP_ONLY=0 SETUP_OTHER=0
  SETUP_ROOT=${AGENTPIER_INSTALL_ROOT:-"${HOME:-}/.local/share/agentpier-app"}
  if [ "$(uname -s 2>/dev/null || true)" = Linux ]; then
    case "${XDG_DATA_HOME:-}" in
      /*) SETUP_DATA_BASE=${XDG_DATA_HOME%/};;
      *) SETUP_DATA_BASE="${HOME:-}/.local/share";;
    esac
    SETUP_DATA=${AGENTPIER_DATA_DIR:-"$SETUP_DATA_BASE/agentpier"}
  else
    SETUP_DATA=${AGENTPIER_DATA_DIR:-"${HOME:-}/Library/Application Support/AgentPier"}
  fi
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --no-service|--skip-dependencies|--with-assistants|--with-agent-browser|--with-rea|--with-craft-anything|--with-hermes|--with-android-devices|--no-path-change)
        SETUP_OTHER=1
        ;;
      --dependencies-only)
        SETUP_ONLY=1
        ;;
      --port)
        case "${2:-}" in
          ''|*[!0-9]*) echo '--port requires a port number from 1024 to 65535.' >&2; return 1;;
        esac
        [ "${#2}" -le 5 ] && [ "$2" -ge 1024 ] && [ "$2" -le 65535 ] || {
          echo '--port requires a port number from 1024 to 65535.' >&2
          return 1
        }
        SETUP_OTHER=1
        shift
        ;;
      --install-root|--data-dir)
        [ "$#" -gt 1 ] && [ -n "$2" ] || {
          echo "$1 requires a value." >&2
          return 1
        }
        case "$2" in --*) echo "$1 requires a value." >&2; return 1;; esac
        if [ "$1" = --install-root ]; then SETUP_ROOT=$2; else SETUP_DATA=$2; fi
        SETUP_OTHER=1
        shift
        ;;
      *) echo "Unknown setup option: $1" >&2; return 1;;
    esac
    shift
  done
  if [ "$SETUP_ONLY" = 1 ] && [ "$SETUP_OTHER" = 1 ]; then
    echo '--dependencies-only cannot be combined with other setup options.' >&2
    return 1
  fi
  [ "$SETUP_ONLY" = 1 ] && return 0
  case "$SETUP_ROOT" in /*) ;; *) echo 'Setup paths must be absolute.' >&2; return 1;; esac
  case "$SETUP_DATA" in /*) ;; *) echo 'Setup paths must be absolute.' >&2; return 1;; esac
  [ "$SETUP_ROOT" != / ] || { echo 'The install root cannot be the filesystem root.' >&2; return 1; }
  for SETUP_PATH in "$SETUP_ROOT" "$SETUP_DATA"; do
    case "$SETUP_PATH" in
      /|*[!/]) ;;
      *) echo 'Setup requires normalized absolute paths without dot segments.' >&2; return 1;;
    esac
    case "$SETUP_PATH/" in
      *'/./'*|*'/../'*|*'//'*) echo 'Setup requires normalized absolute paths without dot segments.' >&2; return 1;;
    esac
  done
  case "$SETUP_DATA/" in
    "$SETUP_ROOT/"*) echo 'The data directory must be outside the install root.' >&2; return 1;;
  esac
}

# Linux preflight of the online installer and setup.sh, after validate_setup_options.
# AGENTPIER_TEST_SYSTEMD_DIR exists only for tests; unset, the real systemd marker counts.
check_linux_setup() {
  case "$(uname -m)" in
    x86_64|aarch64) ;;
    *) echo 'Unsupported Linux architecture.' >&2; return 1;;
  esac
  [ "$(id -u)" != 0 ] || { echo 'Run setup as your normal user, without sudo.' >&2; return 1; }
  LINUX_SKIP_DEPENDENCIES=0 LINUX_NO_SERVICE=0 LINUX_DEPENDENCIES_ONLY=0
  for LINUX_OPTION in "$@"; do
    case "$LINUX_OPTION" in
      --skip-dependencies) LINUX_SKIP_DEPENDENCIES=1;;
      --no-service) LINUX_NO_SERVICE=1;;
      --dependencies-only) LINUX_DEPENDENCIES_ONLY=1;;
    esac
  done
  if [ "$LINUX_SKIP_DEPENDENCIES" = 0 ] && ! command -v apt-get >/dev/null 2>&1; then
    echo 'AgentPier installs its Linux packages with apt-get, which this system does not have.' >&2
    echo 'Install tmux, Git and the OpenSSH client (8.9 or newer) with your package manager,' >&2
    echo 'ideally also libgomp and libatomic, then rerun with --skip-dependencies.' >&2
    return 1
  fi
  if [ "$LINUX_NO_SERVICE" = 0 ] && [ "$LINUX_DEPENDENCIES_ONLY" = 0 ] &&
    [ ! -d "${AGENTPIER_TEST_SYSTEMD_DIR:-/run/systemd/system}" ]; then
    echo 'The AgentPier service needs systemd, which is not running on this system.' >&2
    echo 'Rerun with --no-service to install without the service.' >&2
    return 1
  fi
}

# Used only when the installer must download its temporary Node runtime.
ensure_bootstrap_tools() {
  BOOTSTRAP_PACKAGES=
  command -v curl >/dev/null 2>&1 || BOOTSTRAP_PACKAGES="$BOOTSTRAP_PACKAGES curl"
  command -v tar >/dev/null 2>&1 || BOOTSTRAP_PACKAGES="$BOOTSTRAP_PACKAGES tar"
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    BOOTSTRAP_PACKAGES="$BOOTSTRAP_PACKAGES coreutils"
  fi
  [ -n "$BOOTSTRAP_PACKAGES" ] || return 0
  for BOOTSTRAP_OPTION in "$@"; do
    if [ "$BOOTSTRAP_OPTION" = '--skip-dependencies' ]; then
      echo "Missing Node bootstrap packages:$BOOTSTRAP_PACKAGES. Install them or omit --skip-dependencies." >&2
      return 1
    fi
  done
  echo "Installing Node bootstrap packages:$BOOTSTRAP_PACKAGES" >&2
  case "$PLATFORM" in
    darwin)
      /bin/sh "$SCRIPT_DIR/install-homebrew.sh" || return 1
      # Package names above are fixed, trusted tokens, intentionally split here.
      brew install $BOOTSTRAP_PACKAGES || return 1
      ;;
    linux)
      command -v apt-get >/dev/null 2>&1 || { echo "Install$BOOTSTRAP_PACKAGES with your package manager, then retry." >&2; return 1; }
      if [ "$(id -u)" = 0 ]; then
        apt-get update && apt-get install -y $BOOTSTRAP_PACKAGES || return 1
      elif [ -t 0 ]; then
        sudo apt-get update && sudo apt-get install -y $BOOTSTRAP_PACKAGES || return 1
      else
        sudo -n apt-get update && sudo -n apt-get install -y $BOOTSTRAP_PACKAGES || return 1
      fi
      ;;
  esac
  command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1 &&
    { command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1; } || {
      echo 'Node bootstrap tools are still unavailable. Check installation and PATH.' >&2
      return 1
    }
}
