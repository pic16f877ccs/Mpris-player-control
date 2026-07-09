export class EventEmitter {
    constructor() {
        this._listeners = new Map();
    }

    on(eventName, callback) {
        if (!this._listeners.has(eventName)) {
            this._listeners.set(eventName, new Set());
        }

        this._listeners.get(eventName).add(callback);

        return () => this.off(eventName, callback);
    }

    off(eventName, callback) {
        const callbacks = this._listeners.get(eventName);
        if (!callbacks) {
            return;
        }

        callbacks.delete(callback);
        if (callbacks.size === 0) {
            this._listeners.delete(eventName);
        }
    }

    emit(eventName, payload) {
        const callbacks = this._listeners.get(eventName);
        if (!callbacks) {
            return;
        }

        for (const callback of callbacks) {
            callback(payload);
        }
    }

    clear() {
        this._listeners.clear();
    }
}
