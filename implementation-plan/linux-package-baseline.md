# Linux packaging baseline

The v0.6.0 and v0.6.1 AppImages failed to launch on Debian 13 with glibc 2.41.
Their bundled GLib, WebKitGTK and JavaScriptCore require newer glibc symbols.
The same build-and-launch job used GitHub's floating Ubuntu runner label, which
moved to Ubuntu 26.04. Building and testing on that image missed the older
distribution failure.

Pin the Linux package matrix to Ubuntu 24.04 and keep the release launch check
for both installers. The delivery test checks that the Linux package job uses the
pinned image. Exercise the AppImage on Debian 13 before shipping.
