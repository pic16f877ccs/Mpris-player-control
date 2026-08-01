import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {loadInterfaceXML} from 'resource:///org/gnome/shell/misc/fileUtils.js';

const DBusIface = loadInterfaceXML('org.freedesktop.DBus');
const DBusProxy = Gio.DBusProxy.makeProxyWrapper(DBusIface);

const MprisIface = loadInterfaceXML('org.mpris.MediaPlayer2');
const MprisProxy = Gio.DBusProxy.makeProxyWrapper(MprisIface);

const MPRIS_PLAYER_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_OBJECT_PATH = '/org/mpris/MediaPlayer2';

export const SelectionMode = Object.freeze({
    AUTO: 'auto',
    MANUAL: 'manual',
});

export const PlayerRegistry = GObject.registerClass({
    GTypeName: 'PlayerRegistry',
    Signals: {
        'player-added': {
            param_types: [
                GObject.TYPE_STRING,
                GObject.TYPE_STRING,
            ],
        },
        'player-removed': { param_types: [GObject.TYPE_STRING] },
    },
}, class PlayerRegistry extends GObject.Object {
    _init() {
        super._init();

        this._playerNames = new Map();
        this._pendingRemovals = new Set();
        this._proxyDBus = null;
        this._initialized = false;
    }

    is_initialized() {
        return this._initialized;
    }

    async initialize() {
        if (this._initialized)
            return;

        if (!this._initializePromise) {
            this._initializePromise = new Promise((resolve, reject) => {
                this._proxyDBus = new DBusProxy(
                    Gio.DBus.session,
                    'org.freedesktop.DBus',
                    '/org/freedesktop/DBus',
                    async (_proxy, error) => {
                        if (error) {
                            logError(error, 'Failed to initialize the main org.freedesktop.DBus proxy');
                            reject(error);
                            return;
                        }
                        try {
                            await this._scanPlayers();
                            this._proxyDBus.connectSignal(
                                'NameOwnerChanged',
                                this._onNameOwnerChanged.bind(this)
                            );
                            this._initialized = true;
                            resolve();
                        } catch (e) {
                            logError(e, 'Failed to complete PlayerRegistry setup sequence');
                            reject(e);
                        }
                    }
                );
            });
        }
        return this._initializePromise;
    }

    async _scanPlayers() {
        try {
            const [busNames] = await this._proxyDBus.ListNamesAsync();
            const mprisBuses = busNames.filter(name => name.startsWith(MPRIS_PLAYER_PREFIX));

            for (const busName of mprisBuses) {
                if (this._playerNames.has(busName))
                    continue;

                const humanName = await this.getPlayerName(busName);
                this._playerNames.set(busName, humanName);
                this.emit('player-added', busName, humanName);
            }
        } catch (e) {
            logError(e, 'Failed to perform initial DBus player scan');
        }
    }

    _onNameOwnerChanged(_proxy, _sender, [name, oldOwner, newOwner]) {
        if (!name.startsWith(MPRIS_PLAYER_PREFIX))
            return;

        if (oldOwner && !newOwner) {
            if (this._playerNames.delete(name)) {
                this.emit('player-removed', name);
            } else {
                this._pendingRemovals.add(name);
            }
            return;
        }

        if (newOwner && !oldOwner) {
            if (!this._playerNames.has(name)) {
                this.getPlayerName(name).then(humanName => {
                    if (this._pendingRemovals.has(name)) {
                        this._pendingRemovals.delete(name);
                        return;
                    }

                    this._playerNames.set(name, humanName);
                    this.emit('player-added', name, humanName);
                }).catch(err => {
                    logError(err, `Failed to handle runtime player registration for ${name}`);
                });
            }
        }
    }

    _mprisProxyAsync(mprisDBusName) {
        return new Promise((resolve) => {
            new MprisProxy(
                Gio.DBus.session,
                mprisDBusName,
                MPRIS_OBJECT_PATH,
                (proxy, error) => {
                    if (error) {
                        logError(error, `Could not initialize active proxy for ${mprisDBusName}`);
                        resolve(null);
                    } else {
                        resolve(proxy);
                    }
                }
            );
        });
    }

    _generateUnknownPlayerName() {
        let maxNumber = 0;
        const baseName = _('Unknown player');

        for (const name of this._playerNames.values()) {
            if (name.startsWith(baseName)) {
                const numPart = name.replace(baseName, '').trim();
                const num = parseInt(numPart, 10);
                if (!isNaN(num) && num > maxNumber)
                    maxNumber = num;
            }
        }

        return `${baseName} ${maxNumber + 1}`;
    }

    //async getPlayerName(busName) {
    //    if (!busName)
    //        return _('Unknown player');

    //    const raw = busName.split('.').pop() || '';
    //    const fallback = raw.charAt(0).toUpperCase() + raw.slice(1);

    //    try {
    //        const proxy = await this._mprisProxyAsync(busName);
    //        if (!proxy)
    //            return this._generateUnknownPlayerName();

    //        const desktopId = proxy.DesktopEntry && `${proxy.DesktopEntry}.desktop`;
    //        const app = desktopId
    //            ? Shell.AppSystem.get_default().lookup_app(desktopId)
    //            : null;

    //        return app?.get_name()?.trim()
    //            || proxy.Identity?.trim()
    //            || fallback;
    //    } catch (e) {
    //        logError(e, `[PlayerRegistry] getPlayerName(${busName}) failed`);
    //        return this._generateUnknownPlayerName();
    //    }
    //}
    async getPlayerName(busName) {
        if (!busName)
            return _('Unknown player');

        // Normalized fallback
        const raw = busName.split('.').pop() || '';
        const fallback = raw
            .replace(/[-_]+/g, ' ')
            .replace(/\b\w/g, c => c.toUpperCase());

        let proxy;
        try {
            proxy = await this._mprisProxyAsync(busName);
        } catch (e) {
            logError(e, `[PlayerRegistry] proxy init failed for ${busName}`);
            return this._generateUnknownPlayerName();
        }

        if (!proxy)
            return this._generateUnknownPlayerName();

        // DesktopEntry → GNOME AppSystem lookup
        const desktopId = proxy.DesktopEntry && `${proxy.DesktopEntry}.desktop`;
        const app = desktopId
            ? Shell.AppSystem.get_default().lookup_app(desktopId)
            : null;

        const name =
            app?.get_name()?.trim() ||
            proxy.Identity?.trim() ||
            fallback;

        // Ensure stable uniqueness
        if ([...this._playerNames.values()].includes(name))
            return this._generateUnknownPlayerName();

        return name;
    }

    getSelectorList() {
        return [...this._playerNames].map(([busName, humanName]) => ({
            busName,
            humanName,
        }));
    }

    async resolve(busName) {
        if (!this._playerNames.has(busName))
            return null;

        const proxy = await this._mprisProxyAsync(busName);
        if (!proxy)
            return null;

        return {
            busName,
            proxy,
            humanName: this._playerNames.get(busName),
            iconName: this._getIconNameFromProxy(proxy),
        };
    }

    async getPlayerIconByBus(busName) {
        const fallback = 'multimedia-audio-player-symbolic';

        if (!this._playerNames.has(busName))
            return fallback;

        try {
            const proxy = await this._mprisProxyAsync(busName);
            if (!proxy)
                return fallback;

            return this._getIconNameFromProxy(proxy);
        } catch (e) {
            logError(e, `[PlayerRegistry] getPlayerIconByBus(${busName}) failed`);
            return fallback;
        }
    }

    _getIconNameFromProxy(proxy) {
        const fallback = 'multimedia-audio-player-symbolic';

        const desktopId = proxy?.DesktopEntry && `${proxy.DesktopEntry}.desktop`;
        if (!desktopId)
            return fallback;

        const app = Shell.AppSystem.get_default().lookup_app(desktopId);
        return app?.get_icon()?.to_string() ?? fallback;
    }

    humanName(busName) {
        return this._playerNames.get(busName) ?? null;
    }

    has(busName) {
        return this._playerNames.has(busName);
    }

    busNames() {
        return this._playerNames.keys();
    }

    entries() {
        return this._playerNames.entries();
    }

    values() {
        return this._playerNames.values();
    }

    firstBusName() {
        return this._playerNames.keys().next().value ?? null;
    }

    size() {
        return this._playerNames.size;
    }

    destroy() {
        if (this._proxyDBus && this._nameOwnerChangedId !== null) {
            this._proxyDBus.disconnectSignal(this._nameOwnerChangedId);
            this._nameOwnerChangedId = null;
        }

        this._proxyDBus = null;

        this._playerNames.clear();
        this._pendingRemovals.clear();

        this._initializePromise = null;

        this._initialized = false;
    }
});

export class PlayerSelector {
    constructor(registry, settings) {
        this._settings = settings;
        this._registry = registry;
        const mode = this._settings.get_boolean('auto-select')
            ? SelectionMode.AUTO
            : SelectionMode.MANUAL;

        this._selection = {
            mode,
            currentBusName: null,
            lastActiveBusName: null,
            preferredBusName: this._settings.get_string('preferred-player'),
            selectedBusName: this._settings.get_string('selected-player'),
        };
    }

    async select() {
        let busName = null;

        if (this._selection.mode === SelectionMode.AUTO) {
            busName = this._getPreferredBusName();
        } else if (this._registry.has(this._selection.selectedBusName)) {
            busName = this._selection.selectedBusName;
        }

        this._setCurrentBusName(busName);

        return busName
            ? this._registry.resolve(busName)
            : null;
    }

    setByModeBusName(busName) {
        if (this._selection.mode === SelectionMode.AUTO)
            this._setPreferredBusName(busName);
        else
            this._setSelectedBusName(busName);
    }

    setModeBool(bool) {
        const mode = bool ? SelectionMode.AUTO : SelectionMode.MANUAL;

        if (this._selection.mode === mode)
            return;

        this._selection.mode = mode;
    }

    _setPreferredBusName(busName) {
        if (!busName)
             return;

        this._settings.set_string('preferred-player', busName);
        this._selection.preferredBusName = busName;

    }

    _setSelectedBusName(busName) {
        if (!busName)
             return;

        this._selection.selectedBusName = busName;
        this._settings.set_string('selected-player', busName);
    }

    _setMode(mode) {
        if (this._selection.mode === mode)
            return;

        this._selection.mode = mode;
    }

    _setCurrentBusName(busName) {
        if (this._selection.currentBusName === busName)
            return;

        this._selection.currentBusName = busName;

        if (this._selection.mode === SelectionMode.AUTO)
            this._selection.lastActiveBusName = busName;
    }

    _getPreferredBusName() {
        for (const busName of this._getCandidateBusNames()) {
            if (busName && this._registry.has(busName))
                return busName;
        }

        return null;
    }

    _getCandidateBusNames() {
        return [
            this._selection.currentBusName,
            this._selection.preferredBusName,
            this._selection.lastActiveBusName,
            this._registry.firstBusName(),
        ];
    }

    get currentBusName() {
        return this._selection.currentBusName;
    }

    get mode() {
        return this._selection.mode;
    }

    get selectedBusName() {
        return this._selection.selectedBusName;
    }

    get preferredBusName() {
        return this._selection.preferredBusName;
    }
}
