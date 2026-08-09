export class Logger {
    constructor(scope = 'mpris-player-control') {
        this._scope = scope;
    }

    debug(message) {
        console.debug(`[${this._scope}] ${message}`);
    }

    info(message) {
        console.info(`[${this._scope}] ${message}`);
    }

    warn(message) {
        console.warn(`[${this._scope}] ${message}`);
    }

    error(error, message = 'Unexpected error') {
        if (error) {
            logError(error, `[${this._scope}] ${message}`);
            return;
        }

        console.error(`[${this._scope}] ${message}`);
    }
}

export function createLogger(scope) {
    return new Logger(scope);
}
