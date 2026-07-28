import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { ALLOW_AMPLIFIED_VOLUME_KEY, AUDIO_VOLUME_ICONS } from './constants.js';

export class VolumeControl {
    constructor(settings, logger) {
        this._settings = settings;
        this._volumeMixerControl = getMixerControl();
        this._logger = logger;

        this._preferredVolumeTransitionId = 0;

        this._soundSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.sound',
        });

        this._allowAmplified = this._soundSettings.get_boolean(ALLOW_AMPLIFIED_VOLUME_KEY);

        this._soundSettings.connectObject(
            `changed::${ALLOW_AMPLIFIED_VOLUME_KEY}`, () => {
                this._allowAmplified = this.soundSettings.get_boolean(ALLOW_AMPLIFIED_VOLUME_KEY);
            },
            this
        );
    }

    /* --------------------------------------------------------------------------
     * Volume Input Bindings
     * -------------------------------------------------------------------------- */

    connectVolumeControl(playerIcon, signalRegistry) {
        playerIcon.reactive = true;

        if (!signalRegistry.has('player-icon.scroll-event')) {
            signalRegistry.connect(
                'player-icon.scroll-event',
                playerIcon,
                'scroll-event',
                (_actor, event) => {
                    const direction = event.get_scroll_direction();
                    if (direction === Clutter.ScrollDirection.UP)
                        this._adjustStreamVolume(0.25);
                    else if (direction === Clutter.ScrollDirection.DOWN)
                        this._adjustStreamVolume(-0.25);
                    else
                        return Clutter.EVENT_PROPAGATE;

                    return Clutter.EVENT_STOP;
                }
            );
        }

        if (!signalRegistry.has('player-icon.button-press-event')) {
            signalRegistry.connect(
                'player-icon.button-press-event',
                playerIcon,
                'button-press-event',
                (_actor, event) => {
                    if (event.get_button() !== Clutter.BUTTON_MIDDLE)
                        return Clutter.EVENT_PROPAGATE;

                    this._applyPreferredVolume();
                    return Clutter.EVENT_STOP;
                }
            );
        }
    }

    disconnectVolumeControl(playerIcon, signalRegistry) {
        playerIcon.reactive = false;

        signalRegistry.disconnect('player-icon.scroll-event');
        signalRegistry.disconnect('player-icon.button-press-event');
    }

    /* --------------------------------------------------------------------------
     * Core Volume Logic
     * -------------------------------------------------------------------------- */

    _adjustStreamVolume(increment) {
        this._stopPreferredVolumeTransition();

        const stream = this._getActiveStream();
        if (!stream)
            return;

        const activePlayerName = this._getActivePlayerIdentity();
        const maxVolume = this._getMaxVolume();

        const step = maxVolume / 30;
        let newVolume = stream.volume + step * increment;
        newVolume = Math.round(Math.clamp(newVolume, 0, maxVolume));

        stream.volume = newVolume;
        stream.push_volume();

        this._showVolumeOsd(stream, activePlayerName, maxVolume);
    }

    _applyPreferredVolume() {
        if (this._preferredVolumeTransitionId)
            return;

        const stream = this._getActiveStream();
        if (!stream)
            return;

        const activePlayerName = this._getActivePlayerIdentity();
        const maxVolume = this._getMaxVolume();

        const userPreferredVolume = this._settings.get_uint('preferred-volume');
        const preferredPercent = this._allowAmplified
            ? Math.clamp(userPreferredVolume, 0, 150)
            : Math.clamp(userPreferredVolume, 0, 100);

        const preferredVolume = Math.round(
            (preferredPercent / 100) * this._volumeMixerControl.get_vol_max_norm()
        );

        const targetVolume = Math.clamp(preferredVolume, 0, maxVolume);

        if (stream.volume === targetVolume) {
            this._showVolumeOsd(stream, activePlayerName, maxVolume);
            return;
        }

        this._startPreferredVolumeTransition(stream, targetVolume, activePlayerName, maxVolume);
    }

    _startPreferredVolumeTransition(stream, targetVolume, activePlayerName, maxVolume) {
        const startVolume = stream.volume;
        const durationMs = this._getPreferredVolumeTransitionDurationMs(
            startVolume,
            targetVolume,
            maxVolume
        );

        const playerProxy = this._activeProxy;
        const startTimeMs = GLib.get_monotonic_time() / 1000;
        const intervalMs = 50;

        this._preferredVolumeTransitionId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            intervalMs,
            () => {
                if (this._activeProxy !== playerProxy) {
                    this._stopPreferredVolumeTransition();
                    return GLib.SOURCE_REMOVE;
                }

                const elapsedMs = (GLib.get_monotonic_time() / 1000) - startTimeMs;
                const linearProgress = Math.clamp(elapsedMs / durationMs, 0, 1);
                const easedProgress = this._computeLogEaseInProgress(linearProgress);

                const nextVolume = Math.round(
                    startVolume + (targetVolume - startVolume) * easedProgress
                );

                try {
                    stream.volume = Math.clamp(nextVolume, 0, maxVolume);
                    stream.push_volume();
                } catch (e) {
                    this._logger.error(e, 'Preferred volume transition failed');
                    this._stopPreferredVolumeTransition();
                    return GLib.SOURCE_REMOVE;
                }

                this._showVolumeOsd(stream, activePlayerName, maxVolume);

                if (linearProgress >= 1 || stream.volume === targetVolume) {
                    stream.volume = targetVolume;
                    stream.push_volume();
                    this._showVolumeOsd(stream, activePlayerName, maxVolume);
                    this._stopPreferredVolumeTransition();
                    return GLib.SOURCE_REMOVE;
                }

                return GLib.SOURCE_CONTINUE;
            }
        );

        GLib.Source.set_name_by_id(
            this._preferredVolumeTransitionId,
            '[mpris-player-control] preferred volume transition'
        );
    }

    _stopPreferredVolumeTransition() {
        if (!this._preferredVolumeTransitionId)
            return;

        GLib.source_remove(this._preferredVolumeTransitionId);
        this._preferredVolumeTransitionId = 0;
    }

    /* --------------------------------------------------------------------------
     * Transition Timing & Easing
     * -------------------------------------------------------------------------- */

    _getPreferredVolumeTransitionDurationMs(startVolume, targetVolume, maxVolume) {
        const diffRatio = Math.abs(targetVolume - startVolume) / Math.max(maxVolume, 1);

        const baseDurationMs =
            diffRatio <= 0.2 ? 500 :
            diffRatio <= 0.5 ? 1000 :
            1500;

        const durationScale =
            Math.clamp(this._settings.get_uint('preferred-volume-transition-duration-scale'), 50, 200) / 100;

        return Math.round(baseDurationMs * durationScale);
    }

    _computeLogEaseInProgress(progress) {
        if (progress <= 0)
            return 0;
        if (progress >= 1)
            return 1;

        const rate = Math.clamp(this._settings.get_uint('preferred-volume-transition-rate'), 2, 30);
        const logBase = Math.log(rate);

        if (logBase === 0)
            return progress;

        return 1 - (Math.log(1 + (rate - 1) * (1 - progress)) / logBase);
    }

    /* --------------------------------------------------------------------------
     * Volume OSD
     * -------------------------------------------------------------------------- */

    _showVolumeOsd(stream, activePlayerName, maxVolume) {
        if (!stream)
            return;

        const gicon = this._getVolumeIcon(stream);

        const maxLevel = maxVolume / this._volumeMixerControl.get_vol_max_norm();

        this._showAll(
            gicon,
            activePlayerName,
            stream.volume / this._volumeMixerControl.get_vol_max_norm(),
            maxLevel
        );
    }

    _showAll(icon, label, level, maxLevel) {
        for (let i = 0; i < Main.osdWindowManager._osdWindows.length; i++)
            Main.osdWindowManager._showOsdWindow(i, icon, label, level, maxLevel);
    }

    /* --------------------------------------------------------------------------
     * Helpers
     * -------------------------------------------------------------------------- */

    _getActivePlayerIdentity() {
        return this._activeProxy?.Identity ?? 'System Volume (Global)';
    }

    setActivePlayer(proxy) {
        if (this._activeProxy === proxy)
            return;

        this._stopPreferredVolumeTransition();
        this._activeProxy = proxy;
    }

    _getActiveStream() {
    if (!this._activeProxy)
        return null;

        const activePlayerName = this._getActivePlayerIdentity();

        return this._volumeMixerControl.get_streams()
            .find(stream => stream.get_name() === activePlayerName)
            ?? this._volumeMixerControl.get_default_sink();
    }

    _getMaxVolume() {
        return this._allowAmplified
            ? this._volumeMixerControl.get_vol_max_amplified()
            : this._volumeMixerControl.get_vol_max_norm();
    }

    _getVolumeIconName(stream) {
        const maxVolume = this._getMaxVolume();
        const ratio = stream.volume / maxVolume;

        if (ratio === 0)
            return 'audio-volume-muted-symbolic';
        if (ratio < 0.33)
            return 'audio-volume-low-symbolic';
        if (ratio < 0.66)
            return 'audio-volume-medium-symbolic';

        return 'audio-volume-high-symbolic';
    }

    _getVolumeIcon(stream) {
        const name = this._getVolumeIconName(stream);

        if (this._volumeIconName === name)
            return this._volumeIcon;

        this._volumeIconName = name;
        this._volumeIcon = new Gio.ThemedIcon({name});

        return this._volumeIcon;
    }

    destroy() {
        this._stopPreferredVolumeTransition();
        this._soundSettings.disconnectObject(this);
        this._soundSettings = null;

        this._volumeMixerControl.close();
        this._volumeMixerControl.destroy();
        this._volumeMixerControl = null;

        this._activeProxy = null;
    }
}
