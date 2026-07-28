import Gio from 'gi://Gio';
import GObject from 'gi://GObject';

import {
    DbusProxyProperties, FREEDESKTOP_DBUS_PROPERTIES_IFACE_XML,
    MPRIS_OBJECT_PATH, MprisPlayerProxy,
} from './constants.js';
import {SignalRegistry} from './infrastructure/SignalRegistry.js';

/**
 * Owns the D-Bus proxies for the currently active MPRIS player and exposes
 * a small, UI-agnostic API over it. Emits signals when track identity,
 * playback status, or attachment state changes; consumers (e.g. the
 * extension's indicator) are expected to react to these signals rather
 * than reach into D-Bus proxies directly.
 *
 * Shuffle handling intentionally stays "one-way": this class never emits
 * a shuffle-related signal. Settings are pushed to the player via
 * syncShuffle(); external shuffle changes on the player side are not
 * observed or reported.
 */
export const MprisPlayerController = GObject.registerClass({
    GTypeName: 'MprisPlayerController',
    Signals: {
        'attached': {},
        'detached': {},
        'track-changed': {},
        'status-changed': {
            param_types: [GObject.TYPE_STRING],
        },
    },
}, class MprisPlayerController extends GObject.Object {
    _init(logger) {
        super._init();

        this._logger = logger;
        this._signalRegistry = new SignalRegistry();

        this._busName = null;
        this._mprisPlayer = null;
        this._dbusProxyProperties = null;

        this._trackIdentity = null;
        this._currentTrack = {title: null, lengthUs: 0};
        this._status = null;

        this._generation = 0;
    }

    isAttached() {
        return this._mprisPlayer !== null;
    }

    get busName() {
        return this._busName;
    }

    /* --------------------------------------------------------------------------
     * Attach / detach
     * -------------------------------------------------------------------------- */

    async attach(selectedPlayer) {
        this.detach();

        const generation = this._generation;

        const busName = selectedPlayer?.busName;
        if (!busName)
            return false;

        try {
            const mprisPlayer = await new MprisPlayerProxy(
                Gio.DBus.session,
                busName,
                MPRIS_OBJECT_PATH
            );

            if (generation !== this._generation) {
                // A newer attach()/detach() happened while we were waiting
                // on D-Bus; discard this result rather than adopting it.
                return false;
            }

            const dbusProxyProperties = await new DbusProxyProperties(
                Gio.DBus.session,
                busName,
                MPRIS_OBJECT_PATH
            );

            if (generation !== this._generation)
                return false;

            this._busName = busName;
            this._mprisPlayer = mprisPlayer;
            this._dbusProxyProperties = dbusProxyProperties;

            this._connectPlayerProperties();

            this._trackIdentity = null;
            this._applyMetadata(this._unpackMetadata());
            this._applyStatus(this._mprisPlayer.PlaybackStatus ?? null, {force: true});

            this.emit('attached');

            return true;
        } catch (e) {
            this._logger?.error(e, `could not attach MPRIS player proxy for ${busName}`);

            if (generation === this._generation)
                this.detach();

            return false;
        }
    }

    detach() {
        ++this._generation;

        const wasAttached = this.isAttached();

        this._signalRegistry.disconnect('player.g-properties-changed');

        this._busName = null;
        this._mprisPlayer = null;
        this._dbusProxyProperties = null;
        this._trackIdentity = null;
        this._currentTrack = {title: null, lengthUs: 0};
        this._status = null;

        if (wasAttached)
            this.emit('detached');
    }

    destroy() {
        this.detach();
        this._signalRegistry.destroy();
        this._logger = null;
    }

    /* --------------------------------------------------------------------------
     * State accessors
     * -------------------------------------------------------------------------- */

    getCurrentTrack() {
        return {...this._currentTrack};
    }

    getPlaybackStatus() {
        return this._status;
    }

    async getPosition() {
        try {
            if (!this._dbusProxyProperties)
                return 0;

            const [value] = await this._dbusProxyProperties.GetAsync(
                'org.mpris.MediaPlayer2.Player',
                'Position',
            );

            const position = value?.deepUnpack?.();
            return Number.isFinite(position) && position >= 0
                ? position
                : 0;
        } catch (e) {
            this._logger?.error(e, 'could not get player position');
            return 0;
        }
    }

    /* --------------------------------------------------------------------------
     * Shuffle (unchanged, one-way: settings -> player only)
     * -------------------------------------------------------------------------- */

    supportsShuffle() {
        return this._getPlayerShuffleState() !== null;
    }

    getShuffle() {
        return this._getPlayerShuffleState();
    }

    syncShuffle(desiredState) {
        const currentState = this._getPlayerShuffleState();

        if (currentState === null)
            return false;

        if (currentState === desiredState)
            return true;

        try {
            this._mprisPlayer.Shuffle = desiredState;
            return true;
        } catch (e) {
            this._logger?.error(e, 'could not set player shuffle');
            return false;
        }
    }

    _getPlayerShuffleState() {
        try {
            return this._mprisPlayer?.Shuffle ?? null;
        } catch {
            return null;
        }
    }

    /* --------------------------------------------------------------------------
     * Playback actions - errors propagate to the caller, no swallowing here
     * -------------------------------------------------------------------------- */

    async playPause() {
        this._assertAttached();
        await this._mprisPlayer.PlayPauseAsync();
    }

    async next() {
        this._assertAttached();
        await this._mprisPlayer.NextAsync();
    }

    async previous() {
        this._assertAttached();
        await this._mprisPlayer.PreviousAsync();
    }

    async stop() {
        this._assertAttached();
        await this._mprisPlayer.StopAsync();
    }

    async seek(offsetUS) {
        this._assertAttached();
        await this._mprisPlayer.SeekAsync(offsetUS);
    }

    _assertAttached() {
        if (!this._mprisPlayer)
            throw new Error('MprisPlayerController: no player attached');
    }

    /* --------------------------------------------------------------------------
     * Internal: property change handling
     * -------------------------------------------------------------------------- */

    _connectPlayerProperties() {
        this._signalRegistry.connect(
            'player.g-properties-changed',
            this._mprisPlayer,
            'g-properties-changed',
            (_proxy, changed, _invalidated) => {
                const unpacked = changed.recursiveUnpack();

                if (unpacked.Metadata)
                    this._applyMetadata(unpacked.Metadata);

                if (unpacked.PlaybackStatus)
                    this._applyStatus(unpacked.PlaybackStatus);
            }
        );
    }

    _unpackMetadata() {
        const metadata = {};

        if (!this._mprisPlayer?.Metadata)
            return metadata;

        for (const property in this._mprisPlayer.Metadata)
            metadata[property] = this._mprisPlayer.Metadata[property].deepUnpack();

        return metadata;
    }

    _applyMetadata(metadata) {
        const title = typeof metadata['xesam:title'] === 'string'
            ? metadata['xesam:title']
            : null;

        const rawLength = metadata['mpris:length'];
        const lengthUs = Number.isFinite(rawLength) && rawLength >= 0
            ? rawLength
            : 0;

        this._currentTrack = {title, lengthUs};

        const identity = this._computeTrackIdentity(metadata, title, lengthUs);
        const identityChanged = identity !== this._trackIdentity;
        this._trackIdentity = identity;

        if (identityChanged)
            this.emit('track-changed');
    }

    _computeTrackIdentity(metadata, title, lengthUs) {
        const trackId = metadata['mpris:trackid'];
        if (typeof trackId === 'string' && trackId.length > 0)
            return trackId;

        // Fall back to title+length when a player doesn't set mpris:trackid,
        // so an art-only metadata refresh doesn't look like a new track.
        return `${title ?? ''}::${lengthUs}`;
    }

    _applyStatus(status, {force = false} = {}) {
        if (!force && status === this._status)
            return;

        this._status = status;
        this.emit('status-changed', status ?? '');
    }
});
