import Gio from 'gi://Gio';
import GObject from 'gi://GObject';

import {DbusProxyProperties, MPRIS_OBJECT_PATH, MprisPlayerProxy} from './constants.js';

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

    async attach(selectedPlayer) {
        this.detach();

        const generation = this._generation;

        const busName = selectedPlayer?.busName;
        if (!busName)
            return false;

        this._cancellable = new Gio.Cancellable();

        try {
            const mprisPlayer = await new MprisPlayerProxy(
                Gio.DBus.session,
                busName,
                MPRIS_OBJECT_PATH,
                this._cancellable,
            );

            if (generation !== this._generation) {
                return false;
            }

            const dbusProxyProperties = await new DbusProxyProperties(
                Gio.DBus.session,
                busName,
                MPRIS_OBJECT_PATH,
                this._cancellable,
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

        this._cancellable?.cancel();
        this._cancellable = null;

        this._mprisPlayer?.disconnectObject(this);

        this._busName = null;
        this._mprisPlayer = null;
        this._dbusProxyProperties = null;
        this._trackIdentity = null;
        this._currentTrack = {title: null, lengthUs: 0};
        this._status = null;

        if (wasAttached)
            this.emit('detached');
    }

    getCurrentTrackTitle() {
        return this._currentTrack.title;
    }

    getCurrentTrackLength() {
        return this._currentTrack.lengthUs;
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
                this._cancellable,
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

    async playPause() {
        this._assertAttached();
        await this._mprisPlayer.PlayPauseAsync(
            this._cancellable,
        ).catch(logError);
    }

    async next() {
        this._assertAttached();
        await this._mprisPlayer.NextAsync(
            this._cancellable,
        ).catch(logError);
    }

    async previous() {
        this._assertAttached();
        await this._mprisPlayer.PreviousAsync(
            this._cancellable,
        ).catch(logError);
    }

    async stop() {
        this._assertAttached();
        await this._mprisPlayer.StopAsync(
            this._cancellable,
        ).catch(logError);
    }

    async seek(offsetUS) {
        this._assertAttached();
        await this._mprisPlayer.SeekAsync(
            offsetUS,
            this._cancellable,
        ).catch(logError);
    }

    _assertAttached() {
        if (!this._mprisPlayer)
            throw new Error('MprisPlayerController: no player attached');
    }

    _connectPlayerProperties() {
        this._mprisPlayer.connectObject(
            'g-properties-changed',
            (_proxy, changed, _invalidated) => {
                const unpacked = changed.recursiveUnpack();

                if (unpacked.Metadata)
                    this._applyMetadata(unpacked.Metadata);

                if (unpacked.PlaybackStatus)
                    this._applyStatus(unpacked.PlaybackStatus);
            },
            this,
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

        const identity = this._computeTrackIdentity(metadata, title, lengthUs);
        const identityChanged = identity !== this._trackIdentity;

        this._currentTrack = {title, lengthUs};
        this._trackIdentity = identity;

        if (identityChanged) {
            this.emit('track-changed');
        }
    }

    _computeTrackIdentity(metadata, title, lengthUs) {
        const trackId = metadata['mpris:trackid'];
        const artist = metadata['xesam:artist'];
        const album = metadata['xesam:album'];
        const url = metadata['xesam:url'];

        return JSON.stringify({
            trackId: trackId ?? null,
            title: title ?? null,
            lengthUs,
            artist: Array.isArray(artist) ? artist : artist ?? null,
            album: album ?? null,
            url: url ?? null,
        });
    }

    _applyStatus(status, {force = false} = {}) {
        if (!force && status === this._status)
            return;

        this._status = status;
        this.emit('status-changed', status ?? '');
    }

    destroy() {
        this.detach();
        this._mprisPlayer?.disconnectObject(this);
        this._logger = null;
    }
});
