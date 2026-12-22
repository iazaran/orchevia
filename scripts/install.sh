#!/bin/sh
# Installs Orchevia on Debian, Ubuntu and systems based on them (x86_64).
#
# Read this file first, then run it with:  sh install.sh
#
# It uses sudo, which can ask for your password, and changes only this:
#   1. /usr/share/keyrings/orchevia-archive-keyring.gpg
#      the public key that Orchevia packages are signed with
#   2. /etc/apt/sources.list.d/orchevia.list
#      the Orchevia package repository, trusted only with that key
#   3. the orchevia package and the system libraries it needs
#
# "sudo apt upgrade" then updates Orchevia with your other packages.
# You can run this file again at any time: it repeats the same steps.
#
# To remove it all (your workflows stay in your home folder):
#   sudo apt remove orchevia
#   sudo rm /etc/apt/sources.list.d/orchevia.list
#   sudo rm /usr/share/keyrings/orchevia-archive-keyring.gpg

set -eu

repository=https://iazaran.github.io/orchevia/apt
keyring=/usr/share/keyrings/orchevia-archive-keyring.gpg
# The SHA-256 of that key file. A download that differs is never installed.
# It comes from the file that scripts/build-apt-repo.sh publishes:
#   sha256sum orchevia-archive-keyring.gpg
# With a new signing key, change it in the same commit. The Pages workflow
# refuses to publish a script and a key that do not belong together.
key_sha256=7b43f1a4537aa6689d5cd09fe2105e7fb581d0cdafe34b4d98f74144c7cf71d2
list=/etc/apt/sources.list.d/orchevia.list

stop() {
  echo "Stopped: $*" >&2
  exit 1
}

# Run one command as the administrator.
admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

# Download $1 to the file $2. A new system often has only wget.
download() {
  if command -v curl >/dev/null; then
    curl --proto '=https' --tlsv1.2 -fsSL -o "$2" "$1"
  else
    wget -q --https-only -O "$2" "$1"
  fi
}

main() {
  [ "$#" -eq 0 ] || stop "this script has no options. Open it to read what it does."

  # Check the system before changing anything.
  [ -r /etc/os-release ] || stop "this system is not Debian, Ubuntu or based on them."
  system=$(. /etc/os-release && echo "${ID:-} ${ID_LIKE:-}")
  case " $system " in
    *" debian "* | *" ubuntu "*) ;;
    *) stop "this system is not Debian, Ubuntu or based on them. Use the AppImage." ;;
  esac
  for tool in dpkg apt-get sha256sum; do
    command -v "$tool" >/dev/null || stop "$tool is missing. Install it first."
  done
  command -v curl >/dev/null || command -v wget >/dev/null ||
    stop "curl and wget are missing. Install one of them first."
  [ "$(dpkg --print-architecture)" = amd64 ] || stop "Orchevia needs an x86_64 system."
  [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null ||
    stop "sudo is missing. Run this script as root."

  echo "This adds the Orchevia package repository and installs Orchevia."

  # Prepare both files as the current user, then copy them into place.
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  download "$repository/orchevia-archive-keyring.gpg" "$work/key" ||
    stop "the signing key could not be downloaded. Nothing was changed."
  echo "$key_sha256  $work/key" | sha256sum -c >/dev/null 2>&1 ||
    stop "the download is not the Orchevia signing key. Nothing was changed. Download this script again and retry."
  echo "deb [arch=amd64 signed-by=$keyring] $repository stable main" >"$work/list"

  admin install -m 644 "$work/key" "$keyring"
  admin install -m 644 "$work/list" "$list"
  admin apt-get update ||
    stop "apt could not update its package lists. Fix the error above and run this again."
  # Never remove another package to make room for this one.
  admin apt-get install -y --no-remove orchevia ||
    stop "apt could not install Orchevia. Fix the error above and run this again."

  echo
  echo "Orchevia is installed. Open it from your applications menu."
  echo "To update it:  sudo apt update && sudo apt upgrade"
  echo "To remove it:  sudo apt remove orchevia"
  echo "               sudo rm $list $keyring"
}

# Nothing runs until the whole file has arrived.
main "$@"
