// A real mouse and keyboard in the session of headless.sh. A website takes a press for
// that of a person only when it comes from the system, not from a script in the page.
import { spawnSync } from 'node:child_process';

/** Runs inside GNOME, which the session starts with `--unsafe-mode` for this. */
function shell(work, ...args) {
  // The answer comes back as letters and digits, so that nothing has to be escaped.
  const code = `(() => {
    const { Clutter, GLib } = imports.gi;
    const answer = (${String(work)})({ Clutter, GLib }, ${args.map((a) => JSON.stringify(a)).join(', ')});
    return Array.from(JSON.stringify(answer ?? null))
      .map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  })()`;
  const { stdout, stderr } = spawnSync(
    'gdbus',
    [
      ...['call', '--session', '--dest', 'org.gnome.Shell'],
      ...['--object-path', '/org/gnome/Shell', '--method', 'org.gnome.Shell.Eval', code],
    ],
    { encoding: 'utf8' },
  );
  const hex = /'"([0-9a-f]+)"'/.exec(stdout)?.[1];
  if (hex === undefined) throw new Error(`GNOME did not answer: ${stdout}${stderr}`);
  return JSON.parse(
    String.fromCharCode(...hex.match(/.{4}/g).map((part) => parseInt(part, 16))),
  );
}

/** GNOME starts with an overview over all windows. */
export const leaveOverview = () =>
  spawnSync('gdbus', [
    ...['call', '--session', '--dest', 'org.gnome.Shell'],
    ...['--object-path', '/org/gnome/Shell'],
    ...['--method', 'org.freedesktop.DBus.Properties.Set'],
    ...['org.gnome.Shell', 'OverviewActive', '<false>'],
  ]);

/** A picture of the whole screen, with menus and calendars of the system. */
export const screenshot = (file) =>
  spawnSync('gdbus', [
    ...['call', '--session', '--dest', 'org.gnome.Shell.Screenshot'],
    ...['--object-path', '/org/gnome/Shell/Screenshot'],
    ...['--method', 'org.gnome.Shell.Screenshot.Screenshot', 'true', 'false', file],
  ]);

/** The windows that are open, with their place on the screen. */
export const windows = () =>
  shell(() =>
    global.get_window_actors().map(({ meta_window: it }) => {
      const { x, y, width, height } = it.get_frame_rect();
      return { title: it.title, x, y, width, height, front: it.has_focus() };
    }),
  );

export const toFront = (title) =>
  shell((_, wanted) => {
    const found = global
      .get_window_actors()
      .find(({ meta_window: it }) => it.title === wanted);
    found?.meta_window.activate(global.get_current_time());
    return found !== undefined;
  }, title);

/** Close a window, as its cross does. */
export const closeWindow = (title) =>
  shell((_, wanted) => {
    const found = global
      .get_window_actors()
      .find(({ meta_window: it }) => it.title === wanted);
    found?.meta_window.delete(global.get_current_time());
    return found !== undefined;
  }, title);

export const moveTo = (x, y) =>
  shell(
    ({ Clutter, GLib }, toX, toY) => {
      const seat = Clutter.get_default_backend().get_default_seat();
      global.walkMouse ??= seat.create_virtual_device(
        Clutter.InputDeviceType.POINTER_DEVICE,
      );
      global.walkMouse.notify_absolute_motion(GLib.get_monotonic_time(), toX, toY);
    },
    x,
    y,
  );

export const button = (down) =>
  shell(({ Clutter, GLib }, pressed) => {
    global.walkMouse.notify_button(
      GLib.get_monotonic_time(),
      Clutter.BUTTON_PRIMARY,
      pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED,
    );
  }, down);

/** Type keys by their names in Clutter, such as `a`, `Tab` or `Return`. */
export const type = (...keys) =>
  shell(({ Clutter, GLib }, names) => {
    const seat = Clutter.get_default_backend().get_default_seat();
    global.walkKeys ??= seat.create_virtual_device(
      Clutter.InputDeviceType.KEYBOARD_DEVICE,
    );
    for (const name of names)
      for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
        global.walkKeys.notify_keyval(
          GLib.get_monotonic_time(),
          Clutter[`KEY_${name}`],
          state,
        );
  }, keys);
