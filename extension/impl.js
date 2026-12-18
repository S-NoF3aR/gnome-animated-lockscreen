// Video Lock Screen — plays a looping, muted video behind the clock and
// password prompt of the GNOME lock screen.
//
// Video file (first one found is used):
//   ~/.local/share/video-lockscreen/lockscreen.{webm,mp4,mkv,mov}
// Settings (fit mode, dim, design clock) are the constants below. Saving
// this file applies the change immediately (extension.js reloads it).

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import 'gi://GstApp?version=1.0';
import St from 'gi://St';
import System from 'system';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// ---- Settings -------------------------------------------------------------
// 'cover'  : fill the whole monitor, cropping edges if aspect ratios differ
// 'contain': show the whole video, black bars if aspect ratios differ
const FIT_MODE = 'cover';
// Darken the video so the clock/text stays readable (0 = none, 1 = black).
const DIM = 0;
// Fade-in duration once the first frame arrives (ms).
const FADE_IN_MS = 400;

// Live clock drawn in the design's style instead of GNOME's big centred
// clock (which would sit on top of the design's title). The design clock's
// spot is given in video pixels and follows the video's scaling/cropping.
const DESIGN_CLOCK = true;
// Hide GNOME's "Click or press a key" hint under the clock.
const HIDE_HINT = true;
// GNOME fades the screen to black and turns the monitors off right after a
// manual lock (Super+L), so the animation would only be seen after a key
// press. true = keep showing the animated lock screen instead; the screen
// still fades and turns off after GNOME's usual idle time (Settings > Power
// > Screen Blank).
const SKIP_FADE_TO_BLACK = true;
// With SKIP_FADE_TO_BLACK: fade to black and switch the monitors off after
// this many seconds without input on the lock screen (0 = never; GNOME's
// Screen Blank time still applies). Any key or mouse move brings it back.
const BLANK_AFTER_S = 60;
const BLANK_FADE_MS = 2000;
const CLOCK = {
    rightX: 2110,       // right edge of the clock, in video pixels (2580x1080 video)
    topY: 70,           // top of the clock, in video pixels
    timeFont: 'Lilita One',
    timeSize: 84,
    dateFont: 'Rounded Mplus 1c ExtraBold',
    dateSize: 30,
    dateGap: 12,
    cream: '#fff3f8',
    deep: '#1e0f2b',
    lilac: '#b07ad6',
    stroke: 4,          // outline thickness, video pixels
    drop: 6,            // drop shadow offset, video pixels
    dateLocale: 'en-GB',
};
// ---------------------------------------------------------------------------

const VIDEO_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'video-lockscreen']);
const VIDEO_NAMES = ['lockscreen.webm', 'lockscreen.mp4', 'lockscreen.mkv', 'lockscreen.mov'];
const DEBUG = false;   // true = log pipeline state, play/pause and idle fades

function findVideo() {
    for (const name of VIDEO_NAMES) {
        const path = GLib.build_filenamev([VIDEO_DIR, name]);
        if (GLib.file_test(path, GLib.FileTest.EXISTS))
            return path;
    }
    return null;
}

/** Decodes a video with GStreamer and pushes frames into a shared St.ImageContent. */
class VideoPlayer {
    constructor(path, onFirstFrame) {
        this._onFirstFrame = onFirstFrame;
        this.content = new St.ImageContent();
        this.width = 0;
        this.height = 0;
        this._frames = 0;
        this._coglContext = global.stage.context.get_backend().get_cogl_context();

        if (!Gst.is_initialized())
            Gst.init(null);

        const loc = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        this._pipeline = Gst.parse_launch(
            `filesrc location="${loc}" ! decodebin ! videoconvert ! ` +
            'video/x-raw,format=RGBA ! ' +
            'appsink name=sink max-buffers=2 drop=true sync=true emit-signals=false');
        this._sink = this._pipeline.get_by_name('sink');

        this._bus = this._pipeline.get_bus();
        this._bus.add_signal_watch();
        this._bus.connect('message', (_bus, msg) => this._onBusMessage(msg));

        // Pull frames on the stage's frame clock. GStreamer runs on its own
        // threads; we only ever touch the appsink from the main thread.
        this._timeline = new Clutter.Timeline({
            actor: global.stage,
            duration: 1000,
            repeat_count: -1,
        });
        this._timeline.connect('new-frame', () => this._pullFrame());
    }

    _onBusMessage(msg) {
        if (msg.type === Gst.MessageType.EOS) {
            // Loop
            this._pipeline.seek_simple(Gst.Format.TIME,
                Gst.SeekFlags.FLUSH | Gst.SeekFlags.KEY_UNIT, 0);
        } else if (msg.type === Gst.MessageType.ERROR) {
            const [err, dbg] = msg.parse_error();
            console.error(`[animated-lockscreen] GStreamer error: ${err.message} (${dbg})`);
            this.pause();
        } else if (msg.type === Gst.MessageType.WARNING) {
            const [err, dbg] = msg.parse_warning();
            console.warn(`[animated-lockscreen] GStreamer warning: ${err.message} (${dbg})`);
        } else if (DEBUG && msg.type === Gst.MessageType.STATE_CHANGED && msg.src === this._pipeline) {
            const [o, n] = msg.parse_state_changed();
            console.log(`[animated-lockscreen] pipeline ${Gst.Element.state_get_name(o)} -> ${Gst.Element.state_get_name(n)}`);
        }
    }

    _pullFrame() {
        this._lastTick = GLib.get_monotonic_time();
        if (this._sleeping) {
            // The screen is drawing again (monitors back on): resume decoding.
            this._sleeping = false;
            if (DEBUG)
                console.log('[animated-lockscreen] screen drawing again, resuming');
            this._pipeline?.set_state(Gst.State.PLAYING);
        }
        const sample = this._sink.try_pull_sample(0);
        if (!sample)
            return;

        const s = sample.get_caps().get_structure(0);
        const [, w] = s.get_int('width');
        const [, h] = s.get_int('height');
        const buffer = sample.get_buffer();
        const data = buffer.extract_dup(0, buffer.get_size());
        const stride = Math.floor(data.length / h);

        this.content.set_bytes(this._coglContext, new GLib.Bytes(data),
            Cogl.PixelFormat.RGBA_8888, w, h, stride);

        const first = this.width === 0;
        this.width = w;
        this.height = h;
        if (first) {
            if (DEBUG)
                console.log(`[animated-lockscreen] first frame ${w}x${h}`);
            this._onFirstFrame?.(w, h);
        }

        // Large frames are copied into JS memory every frame; collect regularly
        // so memory doesn't balloon while the screen stays locked.
        if (++this._frames % 120 === 0)
            System.gc();
    }

    play() {
        if (DEBUG)
            console.log('[animated-lockscreen] play()');
        const r = this._pipeline?.set_state(Gst.State.PLAYING);
        if (DEBUG)
            console.log(`[animated-lockscreen] set_state(PLAYING) -> ${r}`);
        this._sleeping = false;
        this._lastTick = GLib.get_monotonic_time();
        this._timeline?.start();
        // When the monitors are off the stage stops drawing frames; pause
        // decoding then (GNOME 51 no longer exposes the power-save state).
        if (!this._idleWatch) {
            this._idleWatch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                const idleMs = (GLib.get_monotonic_time() - this._lastTick) / 1000;
                if (!this._sleeping && idleMs > 2000) {
                    this._sleeping = true;
                    if (DEBUG)
                        console.log('[animated-lockscreen] screen not drawing, pausing decode');
                    this._pipeline?.set_state(Gst.State.PAUSED);
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    _stopIdleWatch() {
        if (this._idleWatch) {
            GLib.source_remove(this._idleWatch);
            this._idleWatch = 0;
        }
    }

    pause() {
        if (DEBUG)
            console.log('[animated-lockscreen] pause()');
        this._stopIdleWatch();
        this._timeline?.stop();
        this._pipeline?.set_state(Gst.State.PAUSED);
    }

    destroy() {
        this._stopIdleWatch();
        this._timeline?.stop();
        this._timeline = null;
        if (this._pipeline) {
            this._pipeline.set_state(Gst.State.NULL);
            this._bus.remove_signal_watch();
            this._pipeline = null;
            this._sink = null;
            this._bus = null;
        }
    }
}

/** Text with an outline and a drop shadow, like CSS -webkit-text-stroke. */
class OutlinedText {
    constructor(font, color, outline) {
        this.actor = new Clutter.Actor();
        this._font = font;
        this._color = color;
        this._outline = outline;
        this._layers = [];   // [{label, dx, dy}] in video pixels
        const dirs = [];
        for (let i = 0; i < 12; i++)
            dirs.push([Math.cos(i * Math.PI / 6), Math.sin(i * Math.PI / 6)]);
        if (outline) {
            // drop shadow of the outlined glyph, then the outline itself
            for (const [x, y] of dirs)
                this._add(outline.color, x * outline.width, y * outline.width + outline.drop);
            this._add(outline.color, 0, outline.drop);
            for (const [x, y] of dirs)
                this._add(outline.color, x * outline.width, y * outline.width);
        }
        this._add(color, 0, 0);
        this._markup = '';
        this._px = 10;
        this._scale = 1;
    }

    _add(color, dx, dy) {
        const label = new St.Label();
        label.clutter_text.use_markup = true;
        this.actor.add_child(label);
        this._layers.push({label, color, dx, dy});
    }

    setMarkup(markup) {
        this._markup = markup;
        for (const {label} of this._layers)
            label.clutter_text.set_markup(markup);
    }

    setScale(px, scale) {
        this._px = px;
        this._scale = scale;
        for (const {label, color, dx, dy} of this._layers) {
            label.style = `font-family: "${this._font}"; font-size: ${Math.round(px * scale)}px; color: ${color};`;
            label.set_position(Math.round(dx * scale), Math.round(dy * scale));
        }
    }

    get width() {
        return this._layers.at(-1).label.get_preferred_width(-1)[1];
    }

    get height() {
        return this._layers.at(-1).label.get_preferred_height(-1)[1];
    }
}

/** The design's top-right clock: HH:MM (blinking colon) and the date below. */
class DesignClock {
    constructor() {
        this.actor = new Clutter.Actor();
        this._time = new OutlinedText(CLOCK.timeFont, CLOCK.cream,
            {color: CLOCK.deep, width: CLOCK.stroke, drop: CLOCK.drop});
        this._date = new OutlinedText(CLOCK.dateFont, CLOCK.lilac, null);
        this.actor.add_child(this._time.actor);
        this.actor.add_child(this._date.actor);
        this._scale = 1;
        this._anchor = [0, 0];
        this._dateFmt = new Intl.DateTimeFormat(CLOCK.dateLocale,
            {weekday: 'long', day: 'numeric', month: 'long'});
        this.update();
    }

    update() {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        const colon = now.getSeconds() % 2 === 0 ? ':' : '<span alpha="35%">:</span>';
        this._time.setMarkup(`${hh}${colon}${mm}`);
        this._date.setMarkup(GLib.markup_escape_text(this._dateFmt.format(now), -1));
        this._place();
    }

    /** Right edge / top of the clock in monitor-local px, and video scale. */
    setGeometry(rightX, topY, scale) {
        this._anchor = [rightX, topY];
        this._scale = scale;
        this._time.setScale(CLOCK.timeSize, scale);
        this._date.setScale(CLOCK.dateSize, scale);
        this._place();
    }

    _place() {
        const [rx, ty] = this._anchor;
        const s = this._scale;
        const tw = this._time.width, th = this._time.height;
        // Lilita One's line box is taller than its glyphs; CSS used line-height 1.
        const lineH = Math.min(th, CLOCK.timeSize * s);
        this._time.actor.set_position(Math.round(rx - tw), Math.round(ty - (th - lineH) / 2));
        this._date.actor.set_position(Math.round(rx - this._date.width),
            Math.round(ty + lineH + CLOCK.dateGap * s));
    }
}

/** The actors placed inside the unlock dialog: one clipped view per monitor. */
class LockVideo {
    constructor(dialog, path) {
        this._dialog = dialog;
        this._player = new VideoPlayer(path, () => {
            this._layout();
            this._group.ease({opacity: 255, duration: FADE_IN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        });

        this._group = new Clutter.Actor({opacity: 0});
        // Above the (blurred) still background, below clock and prompt.
        const bg = dialog._backgroundGroup;
        if (bg && bg.get_parent() === dialog)
            dialog.insert_child_above(this._group, bg);
        else
            dialog.insert_child_at_index(this._group, 0);

        this._build();
        Main.layoutManager.connectObject('monitors-changed', () => this._build(), this);


        dialog.connectObject('destroy', () => {
            this._dialogGone = true;
            this.destroy();
        }, this);
        this._syncPlaying();

        // Hide GNOME's big time + date and/or its "click or press a key" hint.
        this._gnomeClockParts = [
            ...DESIGN_CLOCK ? [dialog._clock?._time, dialog._clock?._date] : [],
            ...HIDE_HINT ? [dialog._clock?._hint] : [],
        ].filter(Boolean);
        this._gnomeClockParts.forEach(a => a.hide());

        if (DESIGN_CLOCK) {
            this._clockTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._views.forEach(v => v.clock?.update());
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    _syncPlaying() {
        this._player.play();
    }

    _build() {
        this._group.destroy_all_children();
        this._views = [];
        for (const m of Main.layoutManager.monitors) {
            const clip = new St.Widget({
                x: m.x, y: m.y, width: m.width, height: m.height,
                clip_to_allocation: true,
                style: 'background-color: black;',
            });
            const view = new Clutter.Actor({content: this._player.content});
            clip.add_child(view);
            if (DIM > 0) {
                clip.add_child(new St.Widget({
                    width: m.width, height: m.height,
                    style: `background-color: rgba(0,0,0,${DIM});`,
                }));
            }
            let clock = null;
            if (DESIGN_CLOCK) {
                clock = new DesignClock();
                clip.add_child(clock.actor);
            }
            this._group.add_child(clip);
            this._views.push({view, m, clock});
        }
        this._layout();
    }

    _layout() {
        const {width: vw, height: vh} = this._player;
        for (const {view, m, clock} of this._views) {
            if (!vw || !vh) {
                view.set_position(0, 0);
                view.set_size(m.width, m.height);
                continue;
            }
            const sx = m.width / vw, sy = m.height / vh;
            const scale = FIT_MODE === 'contain' ? Math.min(sx, sy) : Math.max(sx, sy);
            const w = Math.round(vw * scale), h = Math.round(vh * scale);
            view.set_size(w, h);
            const x = Math.round((m.width - w) / 2), y = Math.round((m.height - h) / 2);
            view.set_position(x, y);
            clock?.setGeometry(x + CLOCK.rightX * scale, y + CLOCK.topY * scale, scale);
        }
    }

    destroy() {
        if (!this._player)
            return;
        Main.layoutManager.disconnectObject(this);
        this._dialog.disconnectObject(this);
        if (this._clockTimer) {
            GLib.source_remove(this._clockTimer);
            this._clockTimer = 0;
        }
        if (!this._dialogGone)
            this._gnomeClockParts?.forEach(a => a.show());
        this._player.destroy();
        this._player = null;
        this._group.destroy();
        this._onDestroyed?.();
    }
}

export default class LockScreenImpl {
    enable() {
        this._lockVideo = null;
        const shield = Main.screenShield;
        if (!shield)
            return;

        this._shield = shield;
        // The unlock dialog adds itself to this group *before* it has built
        // its contents, so wait until the current construction is finished.
        this._dialogGroup = shield._lockDialogGroup;
        this._dialogGroup.connectObject('child-added', () => this._attachSoon(), this);
        shield.connectObject(
            'lock-screen-shown', () => this._attachSoon(),
            'wake-up-screen', () => this._attachSoon(),
            'active-changed', () => this._attachSoon(), this);

        if (SKIP_FADE_TO_BLACK) {
            this._origLockScreenShown = shield._lockScreenShown;
            const orig = this._origLockScreenShown;
            shield._lockScreenShown = function (params) {
                // No fade to black, and don't announce "active" yet: that
                // makes the power manager switch the monitors off at once.
                this._setActive = () => {};
                try {
                    return orig.call(this, {...params, fadeToBlack: false});
                } finally {
                    delete this._setActive;
                }
            };
            // Once GNOME's normal idle fade has finished, announce "active"
            // so the monitors are switched off as usual.
            shield._longLightbox?.connectObject('notify::active', lb => {
                if (lb.active && shield._isLocked)
                    shield._setActive(true);
            }, this);

            // Fade to black after BLANK_AFTER_S idle while locked. The short
            // lightbox announces "active" once faded, which turns the
            // monitors off; user activity lifts it again (GNOME's own code).
            if (BLANK_AFTER_S > 0 && shield.idleMonitor) {
                this._blankWatch = shield.idleMonitor.add_idle_watch(BLANK_AFTER_S * 1000, () => {
                    if (!shield._isLocked || shield._shortLightbox?.visible)
                        return;
                    if (DEBUG)
                        console.log(`[animated-lockscreen] idle ${BLANK_AFTER_S}s, fading to black`);
                    shield._activateFade(shield._shortLightbox, BLANK_FADE_MS);
                });
            }
        }

        // Extension (re)enabled while already locked.
        this._attachSoon();
    }

    _attachSoon() {
        if (this._attachIdle)
            return;
        this._attachIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._attachIdle = 0;
            this._attach(this._shield?._dialog);
            return GLib.SOURCE_REMOVE;
        });
    }

    _attach(dialog) {
        if (this._lockVideo || !dialog || !dialog._backgroundGroup)
            return;
        const path = findVideo();
        if (!path) {
            console.warn(`[animated-lockscreen] no video found in ${VIDEO_DIR}`);
            return;
        }
        try {
            this._lockVideo = new LockVideo(dialog, path);
            this._lockVideo._onDestroyed = () => (this._lockVideo = null);
            console.log(`[animated-lockscreen] playing ${path}`);
        } catch (e) {
            console.error(`[animated-lockscreen] failed to start: ${e}`);
            this._lockVideo = null;
        }
    }

    disable() {
        if (this._attachIdle) {
            GLib.source_remove(this._attachIdle);
            this._attachIdle = 0;
        }
        if (this._origLockScreenShown) {
            delete this._shield._lockScreenShown;
            if (this._shield._lockScreenShown !== this._origLockScreenShown)
                this._shield._lockScreenShown = this._origLockScreenShown;
            this._origLockScreenShown = null;
            this._shield._longLightbox?.disconnectObject(this);
        }
        if (this._blankWatch) {
            this._shield?.idleMonitor?.remove_watch(this._blankWatch);
            this._blankWatch = 0;
        }
        this._shield?.disconnectObject(this);
        this._shield = null;
        this._dialogGroup?.disconnectObject(this);
        this._dialogGroup = null;
        this._lockVideo?.destroy();
        this._lockVideo = null;
    }
}
