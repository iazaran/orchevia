#!/usr/bin/env bash
# Install the Linux packages on clean systems the way people do, and refuse a
# release that does not install, start, update or leave their data alone.
#
#   scripts/verify-linux-install.sh <bundle-dir> [previous.deb | latest]
#
# <bundle-dir> is Tauri's target/release/bundle: the .deb, and the AppImage when
# there is one. Each system is a new container of an official image, so this
# needs Docker or Podman and the network (apt gets the libraries from Debian and
# Ubuntu). On this computer it writes only to a temporary folder. "latest" gets
# the package of the newest release before this version and checks it with the
# release's own sums. A release that has no files yet does not count.
#
# On each system the check
#   1. installs the .deb with nothing but the packages it asks for, and looks for
#      a missing library, the menu entry and its icon
#   2. starts it as an ordinary person, and expects the window of the app and the
#      workflows in its database, read by the app itself
#   3. removes it, with and without its settings, and expects the data untouched.
#      Installs it again, also with a damaged database, which has its own window
#   4. starts the AppImage
#   5. runs the install script against an apt repository signed with a throwaway
#      key. With the package of an older release it installs that one, adds a
#      workflow, updates with "apt upgrade", goes back and updates again. Each
#      time the app has to open and to read that workflow
# On a system that is too old, apt has to refuse the package and say why.
set -euo pipefail

# What README.md promises. Change both together.
systems=${VERIFY_SYSTEMS-debian:trixie ubuntu:24.04 ubuntu:26.04}
too_old=${VERIFY_TOO_OLD-debian:bookworm}
startup=${VERIFY_STARTUP_SECONDS:-60}
settle=${VERIFY_SETTLE_SECONDS:-5}
identifier=dev.orchevia.app

fail() {
  echo "FAILED: $*" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# In the container, as root. /check holds the packages and the scripts.
# ---------------------------------------------------------------------------

export_apt() {
  export DEBIAN_FRONTEND=noninteractive
  apt=(apt-get -qq -o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Dpkg::Use-Pty=0)
}
quietly() {
  "$@" >/tmp/output 2>&1 || {
    cat /tmp/output >&2
    fail "$*"
  }
}
version_of() { dpkg-query -W -f '${Version}' orchevia 2>/dev/null; }

# as_person <person> <command...>: with nothing of root around it.
as_person() {
  local person=$1 home
  shift
  home=$(getent passwd "$person" | cut -d: -f6)
  setpriv --reuid "$person" --regid "$person" --init-groups \
    env -i HOME="$home" USER="$person" PATH=/usr/local/bin:/usr/bin:/bin \
    XDG_RUNTIME_DIR="/run/user/$(id -u "$person")" "$@"
}

# Whether a window has this title. Its class says "Orchevia" in every case.
window() { grep -qF "\"$1\":" <<<"$(xwininfo -root -tree)"; }
app_window=Orchevia
# The window of src-tauri/src/start_problem.rs.
problem_window='Orchevia could not open your data'
# The name of the workflow that the app has to know, once there is one.
expected=

# start <person> [NAME=value...] <command...>: open the app in that person's home
# folder, expect its window and that it reads the workflows, then close it.
start() { open_app "$app_window" "$@"; }
# The same with a database that nobody can open: a window that says so.
start_with_damaged_data() { open_app "$problem_window" "$@"; }

open_app() {
  local title=$1 person=$2 home database log=/tmp/launch.log session
  shift 2
  # Every person who signs in gets a folder like this one.
  session="/run/user/$(id -u "$person")"
  install -d -m 700 -o "$person" -g "$person" "$session"
  home=$(getent passwd "$person" | cut -d: -f6)
  database="$home/.local/share/$identifier/orchevia.db"
  setsid setpriv --reuid "$person" --regid "$person" --init-groups \
    env -i HOME="$home" USER="$person" PATH=/usr/local/bin:/usr/bin:/bin DISPLAY="$DISPLAY" \
    XDG_RUNTIME_DIR="$session" dbus-run-session -- env "$@" >"$log" 2>&1 &
  local pid=$! ready=
  for _ in $(seq "$startup"); do
    if [ -s "$database" ] && window "$title"; then
      ready=yes
      break
    fi
    window "$problem_window" && break
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  [ -z "$ready" ] || sleep "$settle"
  local problem=
  if [ "$title" != "$problem_window" ] && window "$problem_window"; then
    problem="'$*' could not open the person's data."
  elif [ -z "$ready" ] || ! kill -0 "$pid" 2>/dev/null || ! window "$title"; then
    problem="'$*' did not open the window \"$title\" and its database, or did not keep running."
  elif [ "$title" = "$app_window" ]; then
    works "$person" "$@" || problem="'$*' opens, and does not read the workflows of the person."
  fi
  if [ -n "$problem" ]; then
    cat "$log" >&2
    kill -KILL -- "-$pid" 2>/dev/null || true
    fail "$problem"
  fi
  kill -TERM -- "-$pid" 2>/dev/null || true
  for _ in $(seq 10); do
    kill -0 -- "-$pid" 2>/dev/null || break
    sleep 1
  done
  kill -KILL -- "-$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
}

# works <person> [NAME=value...] <command...>: while the app is open, it names the
# workflows in the database: the sample of a first start, or the one from before.
works() {
  local person=$1 names
  shift
  names=$(as_person "$person" env "$@" list 2>/tmp/list.log) || {
    cat /tmp/list.log >&2
    return 1
  }
  if [ -n "$expected" ]; then grep -qxF "$expected" <<<"$names"; else grep -q '^  id: ' <<<"$names"; fi
}

# Everything that belongs to the person, as one checksum for each file.
data_of() {
  (cd "$(getent passwd "$1" | cut -d: -f6)/.local/share/$identifier" &&
    find . -type f -exec sha256sum {} + | sort -k 2)
}

sql() {
  setpriv --reuid kept --regid kept --init-groups \
    sqlite3 "/home/kept/.local/share/$identifier/orchevia.db" "$1"
}
expect_kept() {
  [ "$(sql 'PRAGMA integrity_check')" = ok ] || fail "the database is damaged $1"
  [ "$(sql "SELECT w.name || '/' || r.status || '/' || s.value FROM workflows w
    JOIN runs r ON r.workflow_id = w.id JOIN settings s ON s.key = 'check.kept'
    WHERE w.id = 'kept-workflow'")" = 'My workflow/success/yes' ] ||
    fail "the workflow, its run or a setting is missing $1"
}

# Build the signed repository of the website from the given packages, with the
# script that builds the real one. Only the download is a stand-in.
repository() {
  local deb
  rm -rf /srv/apt /tmp/releases
  mkdir -p /tmp/releases
  for deb in "$@"; do
    mkdir "/tmp/releases/v$(dpkg-deb -f "$deb" Version)"
    cp "$deb" "/tmp/releases/v$(dpkg-deb -f "$deb" Version)/Orchevia-linux-x86_64.deb"
  done
  cat >/usr/local/bin/gh <<'EOF'
#!/bin/bash
case "$1 $2" in
  'release list') ls /tmp/releases | sort -rV ;;
  'release download')
    while [ "$#" -gt 0 ]; do
      case $1 in --dir) dir=$2 ;; v*) tag=$1 ;; esac
      shift
    done
    cp "/tmp/releases/$tag/"* "$dir/" && cd "$dir" && sha256sum ./*.deb >SHA256SUMS
    ;;
esac
EOF
  chmod +x /usr/local/bin/gh
  APT_SIGNING_KEY=$(gpg --batch --armor --export-secret-keys) \
    quietly bash /check/build-apt-repo.sh /srv/apt
}

# The install script of the website, with this repository in place of the real
# one. curl is a stand-in, because the script accepts only https.
install_script() {
  sed -e "s#^repository=.*#repository=file:/srv/apt#" \
    -e "s#^key_sha256=.*#key_sha256=$(sha256sum /srv/apt/orchevia-archive-keyring.gpg | cut -d ' ' -f 1)#" \
    /check/install.sh >/tmp/install.sh
  cat >/usr/local/bin/curl <<'EOF'
#!/bin/bash
while [ "$#" -gt 1 ]; do
  if [ "$1" = -o ]; then out=$2; fi
  shift
done
cp "${1#file:}" "$out"
EOF
  chmod +x /usr/local/bin/curl
  quietly sh /tmp/install.sh
  rm /usr/local/bin/curl
}

check_tray_library() {
  # The tray library is loaded by name while the app runs.
  # Read the whole cache first. Piping into grep -q can give ldconfig
  # SIGPIPE after a match, failing the check under pipefail.
  local libraries
  libraries=$(ldconfig -p) || fail "ldconfig could not read the library cache."
  grep -Eq '^[[:space:]]*libayatana-appindicator3\.so\.1[[:space:]]' <<<"$libraries" ||
    fail "the package does not bring the library of the tray icon."
}

on_a_clean_system() {
  local new=/check/new.deb previous=/check/previous.deb file size
  export_apt
  "${apt[@]}" update
  useradd -m fresh
  useradd -m kept
  useradd -m image

  # Nothing else is on the system yet, so a library that the package forgets to
  # ask for is missing here.
  quietly "${apt[@]}" install -y --no-install-recommends "$new"
  for file in $(dpkg -L orchevia); do
    [ -f "$file" ] || continue
    if ldd "$file" 2>/dev/null | grep 'not found'; then
      fail "$file needs a library that the package does not ask for."
    fi
  done
  check_tray_library
  echo "Installed Orchevia $(version_of) with everything it needs."

  quietly "${apt[@]}" install -y --no-install-recommends \
    xvfb dbus x11-utils sqlite3 desktop-file-utils binutils gnupg apt-utils
  # Older systems must hear it from apt, not from an app that does not start.
  local needs asks
  needs=$(for file in $(dpkg -L orchevia); do
    [ ! -f "$file" ] || objdump -T "$file" 2>/dev/null || true
  done | grep -v ' w ' | grep -o 'GLIBC_2\.[0-9]*' | sed 's/GLIBC_//' | sort -V | tail -n 1)
  asks=$(dpkg-deb -f "$new" Depends | sed -n 's/.*libc6 (>= \([0-9.]*\)).*/\1/p')
  dpkg --compare-versions "${asks:-0}" ge "$needs" ||
    fail "the program needs glibc $needs, but the package asks for ${asks:-none}."

  local entry=/usr/share/applications/Orchevia.desktop
  quietly desktop-file-validate "$entry"
  command -v "$(sed -n 's/^Exec=//p' "$entry" | cut -d ' ' -f 1)" >/dev/null ||
    fail "the menu entry starts a program that is not there."
  for size in 32x32 128x128; do
    [ -s "/usr/share/icons/hicolor/$size/apps/$(sed -n 's/^Icon=//p' "$entry").png" ] ||
      fail "the $size icon of the menu entry is missing."
  done

  Xvfb :99 -screen 0 1280x800x24 -nolisten tcp -ac >/tmp/xvfb.log 2>&1 &
  export DISPLAY=:99
  for _ in $(seq 50); do
    [ ! -S /tmp/.X11-unix/X99 ] || break
    sleep 0.2
  done
  start fresh orchevia
  echo "The menu entry and its icon are right, and the app opens."

  local before action
  before=$(data_of fresh)
  [ -n "$before" ] || fail "the app wrote no data."
  for action in remove purge; do
    quietly "${apt[@]}" "$action" -y orchevia
    if command -v orchevia >/dev/null || [ -e "$entry" ]; then
      fail "'apt $action' leaves the program or its menu entry behind."
    fi
    [ "$(data_of fresh)" = "$before" ] || fail "'apt $action' changes the person's data."
    quietly "${apt[@]}" install -y --no-install-recommends "$new"
  done
  start fresh orchevia

  # A person has to see a window that says so, and the file has to stay as it is.
  local broken="/home/fresh/.local/share/$identifier/orchevia.db"
  rm -f "$broken"-*
  head -c 20000 /dev/zero | tr '\0' 'x' >"$broken"
  before=$(sha256sum "$broken")
  start_with_damaged_data fresh orchevia
  [ "$(sha256sum "$broken")" = "$before" ] || fail "the app changed a damaged database."
  echo "With a damaged database it opens a window that says so and leaves the file alone."

  quietly "${apt[@]}" remove -y orchevia
  echo "Removing it keeps the person's data, and installing it again opens it."

  if [ -f /check/Orchevia.AppImage ]; then
    # A container has no FUSE, so the AppImage extracts itself.
    start image APPIMAGE_EXTRACT_AND_RUN=1 /check/Orchevia.AppImage
    echo "The AppImage opens."
  fi

  export GNUPGHOME=/tmp/gnupg
  mkdir -m 700 "$GNUPGHOME"
  quietly gpg --batch --pinentry-mode loopback --passphrase '' \
    --quick-gen-key 'Throwaway check key' ed25519 sign 1d
  local now
  now=$(dpkg-deb -f "$new" Version)
  if [ ! -f "$previous" ] ||
    ! dpkg --compare-versions "$(dpkg-deb -f "$previous" Version)" lt "$now"; then
    repository "$new"
    install_script
    [ "$(version_of)" = "$now" ] || fail "the install script did not install $now."
    start kept orchevia
    echo "The install script works. NOT CHECKED: the update, because there is no older package."
    return
  fi

  local old
  old=$(dpkg-deb -f "$previous" Version)
  repository "$previous"
  install_script
  [ "$(version_of)" = "$old" ] || fail "the install script did not install $old."
  start kept orchevia
  sql "INSERT INTO workflows (id, name, definition, created_at, updated_at) VALUES
      ('kept-workflow', 'My workflow',
       '{\"id\":\"kept-workflow\",\"name\":\"My workflow\",\"schemaVersion\":1,\"nodes\":[],\"edges\":[]}',
       '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    INSERT INTO runs (id, workflow_id, status, started_at, finished_at) VALUES
      ('kept-run', 'kept-workflow', 'success', '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z');
    INSERT INTO settings (key, value) VALUES ('check.kept', 'yes');"
  expected='My workflow'
  expect_kept "before the update"

  repository "$previous" "$new"
  quietly "${apt[@]}" update
  # The strictest way to update. When the new package asks for one that is not
  # installed, even as a recommendation, this holds it back, and so does
  # "apt upgrade" on Ubuntu 24.04: people would stay on their version unnoticed.
  quietly "${apt[@]}" upgrade -y
  [ "$(version_of)" = "$now" ] ||
    fail "'apt upgrade' did not bring $now. Does it ask for a new package?"
  start kept orchevia
  expect_kept "after the update"

  quietly "${apt[@]}" install -y --allow-downgrades "orchevia=$old"
  [ "$(version_of)" = "$old" ] || fail "apt did not go back to $old."
  start kept orchevia
  expect_kept "after going back"
  quietly "${apt[@]}" upgrade -y
  start kept orchevia
  expect_kept "after updating again"
  echo "The install script, the update from $old, the way back and the second update keep the data."
}

on_a_system_that_is_too_old() {
  export_apt
  "${apt[@]}" update
  # Not quiet: this is what a person reads.
  if apt-get install -y /check/new.deb >/tmp/output 2>&1; then
    fail "apt installed a package that cannot start here."
  fi
  grep -q 'libc6 (>= ' /tmp/output || {
    cat /tmp/output >&2
    fail "apt refused the package, but not because the system is too old."
  }
  echo "apt refuses the package:$(grep -m 1 'libc6 (>= ' /tmp/output)"
}

case "${1:-}" in
  --clean) on_a_clean_system; exit ;;
  --too-old) on_a_system_that_is_too_old; exit ;;
esac

# ---------------------------------------------------------------------------
# On this computer.
# ---------------------------------------------------------------------------

bundle=${1:-}
previous=${2:-}
if [ -z "$bundle" ] || [ $# -gt 2 ]; then
  echo 'usage: verify-linux-install.sh <bundle-dir> [previous.deb | latest]' >&2
  exit 2
fi
deb=$(find "$bundle/deb" -maxdepth 1 -type f -name '*.deb' -print -quit 2>/dev/null || true)
appimage=$(find "$bundle/appimage" -maxdepth 1 -type f -name '*.AppImage' -print -quit 2>/dev/null || true)
[ -n "$deb" ] || fail "expected a .deb under $bundle/deb"
[ -z "$previous" ] || [ "$previous" = latest ] || [ -s "$previous" ] || fail "there is no package $previous"
engine=${VERIFY_ENGINE:-$(command -v docker || command -v podman || true)}
[ -n "$engine" ] || fail "this check needs Docker or Podman."

work=$(mktemp -d)
names=()
# shellcheck disable=SC2317
cleanup() {
  [ "${#names[@]}" -eq 0 ] || "$engine" rm -f "${names[@]}" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
mkdir "$work/check"
here=$(cd "$(dirname "$0")" && pwd)
cp "$here/verify-linux-install.sh" "$here/build-apt-repo.sh" "$here/install.sh" "$work/check/"
cp "$deb" "$work/check/new.deb"
if [ "$previous" = latest ]; then
  # GitHub's own "latest" can be this version: somebody may publish the release
  # before the files of this run are in it.
  repository=https://github.com/iazaran/orchevia
  package=${deb##*/}
  now=$(cut -d_ -f2 <<<"$package")
  tags=$(git ls-remote --tags --refs "$repository" 'v[0-9]*') ||
    fail "could not read the versions of $repository"
  older=$({ sed 's#.*refs/tags/##' <<<"$tags"; echo "v$now"; } |
    grep -xE 'v[0-9]+\.[0-9]+\.[0-9]+' | sort -Vu | sed "/^v$now\$/,\$d" | tail -n 5 | sort -rV)
  mkdir "$work/release"
  release=
  for tag in $older; do
    from="$repository/releases/download/$tag"
    curl --proto '=https' -fsSL --retry 5 --max-time 300 \
      -o "$work/release/SHA256SUMS" "$from/SHA256SUMS" || continue
    release=$from
    break
  done
  [ -n "$release" ] || fail "no release before $now has its files."
  file=Orchevia-linux-x86_64.deb
  curl --proto '=https' -fsSL --retry 5 --retry-all-errors --max-time 300 \
    -o "$work/release/$file" "$release/$file" || fail "could not download $release/$file"
  (cd "$work/release" && sha256sum -c SHA256SUMS --ignore-missing >/dev/null) ||
    fail "the package of the last release is not the one it published."
  previous="$work/release/Orchevia-linux-x86_64.deb"
fi
[ -z "$previous" ] || cp "$previous" "$work/check/previous.deb"
if [ -n "$appimage" ]; then
  cp "$appimage" "$work/check/Orchevia.AppImage"
  chmod +x "$work/check/Orchevia.AppImage"
fi
chmod -R go+rX "$work"

pids=()
labels=()
# check <mode> <image>: run it in a new container, next to the others.
check() {
  local mode=$1 image=$2 name
  name="orchevia-check-$$-${#names[@]}"
  names+=("$name")
  labels+=("$image")
  # Web views share memory, and a container gets too little of it by default.
  "$engine" run --rm --name "$name" --init --shm-size 1g -v "$work/check:/check:ro" \
    -e "VERIFY_STARTUP_SECONDS=$startup" -e "VERIFY_SETTLE_SECONDS=$settle" \
    "$image" bash /check/verify-linux-install.sh "$mode" >"$work/$name.log" 2>&1 &
  pids+=("$!")
}
for image in $systems; do check --clean "$image"; done
for image in $too_old; do check --too-old "$image"; done
[ "${#pids[@]}" -gt 0 ] || fail "no system to check."

failed=0
for index in "${!pids[@]}"; do
  if wait "${pids[index]}"; then result=ok; else
    result=FAILED
    failed=1
  fi
  echo "== ${labels[index]}: $result"
  cat "$work/${names[index]}.log"
done
exit "$failed"
