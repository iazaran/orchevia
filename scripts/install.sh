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
list=/etc/apt/sources.list.d/orchevia.list

stop() {
  echo "Stopped: $*" >&2
  exit 1
}

# Run one command as the administrator.
admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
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
  for tool in curl dpkg apt-get; do
    command -v "$tool" >/dev/null || stop "$tool is missing. Install it first."
  done
  [ "$(dpkg --print-architecture)" = amd64 ] || stop "Orchevia needs an x86_64 system."
  [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null ||
    stop "sudo is missing. Run this script as root."

  echo "This adds the Orchevia package repository and installs Orchevia."

  # Prepare both files as the current user, then copy them into place.
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  curl --proto '=https' --tlsv1.2 -fsSL \
    -o "$work/key" "$repository/orchevia-archive-keyring.gpg" ||
    stop "the signing key could not be downloaded. Nothing was changed."
  [ -s "$work/key" ] || stop "the signing key is empty. Nothing was changed."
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
