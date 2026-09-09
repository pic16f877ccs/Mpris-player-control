import Clutter from 'gi://Clutter';
import Pango from "gi://Pango";
import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class TrackPopup {
    constructor(trackLabel) {
        this._trackLabel = trackLabel;
        this._boxPointer = new BoxPointer.BoxPointer(St.Side.BOTTOM);
        this._boxPointer.style_class = 'track-popup-boxpointer';
        this._hide();

        this._hbox = new St.BoxLayout({
            style_class: 'track-popup-content',
            x_expand: true,
        });
        this._label = new St.Label({
            style_class: 'track-popup-label',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._label.clutter_text.line_alignment = Pango.Alignment.CENTER;
        this._hbox.add_child(this._label);
        this._boxPointer.bin.set_child(this._hbox);
        Main.uiGroup.add_child(this._boxPointer);

        this._active = false;
        this._trackName = '';
        this._trackLabel.reactive = true;
    }

    activate() {
        if (this._active || !this._trackLabel)
            return;

        this._trackLabel?.connectObject(
            'enter-event', () => this._show(),
            'leave-event', () => this._hide(),
            this,
        );

        this._active = true;
    }

    deactivate() {
        if (!this._active)
            return;

        this._hide();

        this._trackLabel?.disconnectObject(this);
        this._active = false;
    }

    setTrackName(trackName) {
        if (!this._active)
            return;

        this._trackName = trackName ?? '';
        this._label.text = this._trackName;
    }

    _show() {
        if (!this._active || !this._trackName)
            return;
        this._label.text = this._trackName;
        this._boxPointer.setPosition(this._trackLabel, 0.5);
        this._boxPointer.show();
    }

    _hide() {
        this._boxPointer?.hide();
    }

    destroy() {
        this.deactivate();
        if (this._boxPointer) {
            this._boxPointer.get_parent()?.remove_child(this._boxPointer);
            this._boxPointer?.destroy();
            this._boxPointer = null;
        }
        this._label = null;
        this._trackLabel = null;
        this._trackName = '';
    }
}
