// Animated Lock Screen — loader.
//
// GNOME Shell caches extension code until you log out. This loader keeps the
// real code in impl.js and imports a fresh copy of it whenever impl.js is
// saved, so changes apply immediately without logging out.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const RELOAD_DELAY_MS = 300;

export default class AnimatedLockScreenLoader extends Extension {
    enable() {
        this._enabled = true;
        this._generation = 0;
        this._impl = null;
        this._copyDir = GLib.build_filenamev([GLib.get_user_runtime_dir(), this.uuid]);
        GLib.mkdir_with_parents(this._copyDir, 0o700);

        this._source = this.dir.get_child('impl.js');
        this._monitor = this._source.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._monitor.connect('changed', (_m, _f, _o, event) => {
            if (event === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                event === Gio.FileMonitorEvent.CREATED ||
                event === Gio.FileMonitorEvent.RENAMED ||
                event === Gio.FileMonitorEvent.MOVED_IN)
                this._scheduleReload();
        });

        this._reload();
    }

    _scheduleReload() {
        if (this._reloadId)
            GLib.source_remove(this._reloadId);
        this._reloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELOAD_DELAY_MS, () => {
            this._reloadId = 0;
            this._reload();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _reload() {
        const gen = ++this._generation;
        let mod;
        try {
            // A new file name is a new module URL, so the import is not cached.
            const copy = Gio.File.new_for_path(
                GLib.build_filenamev([this._copyDir, `impl-${Date.now()}-${gen}.js`]));
            this._source.copy(copy, Gio.FileCopyFlags.OVERWRITE, null, null);
            mod = await import(copy.get_uri());
            copy.delete(null);
        } catch (e) {
            console.error(`[animated-lockscreen] could not load impl.js, keeping the previous version: ${e}\n${e.stack ?? ''}`);
            return;
        }
        if (!this._enabled || gen !== this._generation)
            return;

        this._disableImpl();
        try {
            this._impl = new mod.default();
            this._impl.enable();
            console.log(`[animated-lockscreen] impl.js loaded (#${gen})`);
        } catch (e) {
            console.error(`[animated-lockscreen] impl.js failed to enable: ${e}\n${e.stack ?? ''}`);
            this._impl = null;
        }
    }

    _disableImpl() {
        try {
            this._impl?.disable();
        } catch (e) {
            console.error(`[animated-lockscreen] impl.js failed to disable: ${e}`);
        }
        this._impl = null;
    }

    disable() {
        this._enabled = false;
        this._generation++;
        if (this._reloadId) {
            GLib.source_remove(this._reloadId);
            this._reloadId = 0;
        }
        this._monitor?.cancel();
        this._monitor = null;
        this._disableImpl();
    }
}
