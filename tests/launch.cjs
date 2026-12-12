// started(start): the browser `start` launches, launched once more if it dies while starting. Chrome can, when many start at once: one
// of its threads adds FC_FONTATIONS to the environment, which moves the array of variables (setenv), while its D-Bus thread is reading
// that array (getenv "DBUS_SYSTEM_BUS_ADDRESS"), and the reader follows memory that was just freed. glibc 2.39 does not guard the two.
// Read from the core dump of Chrome 144.0.7559.132 on 2026-12-03: 1 launch in about 560 with 31 browsers starting together; the
// Chromium that Playwright 1.63 installs (153.0.8010.12) sets the same variable. A browser that died starting has run nothing, so
// the second start is the same start.
module.exports = start => start().catch(start);
