export class SignalRegistry {
    constructor() {
        this._signals = new Map();
    }

    has(key) {
        return this._signals.has(key);
    }

    connect(key, actor, signalName, callback) {
        this.disconnect(key);

        const handlerId = actor.connect(signalName, callback);
        this._signals.set(key, {
            type: 'signal',
            actor,
            handlerId,
        });

        return handlerId;
    }

    connectDbusSignal(key, proxy, signalName, callback) {
        this.disconnect(key);

        const handlerId = proxy.connectSignal(signalName, callback);
        this._signals.set(key, {
            type: 'dbus-signal',
            proxy,
            handlerId,
        });

        return handlerId;
    }

    disconnect(key) {
        const entry = this._signals.get(key);
        if (!entry) {
            return;
        }

        try {
            if (entry.type === 'dbus-signal') {
                entry.proxy?.disconnectSignal(entry.handlerId);
            } else {
                entry.actor?.disconnect(entry.handlerId);
            }
        } catch (_e) {
            // Ignore already disconnected handlers.
        }

        this._signals.delete(key);
    }

    destroy() {
        for (const key of [...this._signals.keys()]) {
            this.disconnect(key);
        }
    }
}
