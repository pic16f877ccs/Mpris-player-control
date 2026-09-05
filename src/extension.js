import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from "gi://Pango";
import St from 'gi://St';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {CONTROL_KEYS_LAYOUT, TRIPLE_CONTROL_KEYS, IndicatorFlexibility} from './constants.js';
import {createLogger} from './logger.js';
import {MprisPlayerController} from './mprisPlayerController.js';
import {OsdProgressWindow} from './osdProgress.js';
import {PlayerRegistry, PlayerSelector} from './playerRegistry.js';
import {VolumeControl} from './volumeControl.js';

export default class MprisPlayerControlExtension extends Extension {
    enable() {
        this._logger = createLogger('mpris-player-control');
        this._playerRegistry = new PlayerRegistry();
        this._playerController = new MprisPlayerController(this._logger);

        this._indicator = new PanelMenu.Button(0.5, this.metadata.name, false);
        this._indicator?._clickGesture?.set_enabled(false);

        this._initSettings();

        this._selectionGeneration = 0;
        this._currentTrackTitle = null;

        this._controlButtonsHandlers = {
            'Backward': null,
            'Paused': null,
            'Playing': null,
            'Stopped': null,
            'Forward': null,
        };

        const monitorIndex = global.display.get_current_monitor();
        this._osdWindow = new OsdProgressWindow(
            monitorIndex,
            this._settings.get_uint('progress-indicator-width'),
        );
        this._playerSelector = new PlayerSelector(this._playerRegistry, this._settings);
        this._volumeControl = new VolumeControl(
            this._settings,
            this._logger,
        );

        this._initPlayerIndicator();
        this._addPlaybackButtons(this._playbackButtonLayout);
        this._initSignalConnects();
        this._initPlayerControllerSignals();

        void this._initPlayerRegistry().catch(e => {
            this._logger.error(e, 'could not initialize player registry');
        });
    }

    _hasIndicatorBoxChild(boxChildName) {
        return this._indicatorBox.get_children()
            .find((child) => { return child.get_name() === boxChildName; });
    }

    _removeIndicatorBoxChildren(boxChild) {
        const boxChildName = boxChild.get_name();

        this._indicatorBox.get_children()
            .forEach(child => {
                if(child.get_name() === boxChildName) {
                    this._trackPopup.deactivate();

                    this._indicatorBox.remove_child(child);
                }
            });
    }

    _insertIfHasNotControlBoxChild(boxChild, index) {
        if(!this._hasIndicatorBoxChild(boxChild.get_name())) {
            this._indicatorBox.insert_child_at_index(boxChild, index);

            if (this._showTrackPopup)
                this._trackPopup.activate();
        }
    }

    _updateIndicatorFlexibility() {
        const hasTitle = typeof this._currentTrackTitle === 'string'
            && this._currentTrackTitle.length > 0;

        if(IndicatorFlexibility.fixedMaximal === this._flexibility) {
            this._insertIfHasNotControlBoxChild(this._trackLabel, 1);

            this._trackLabel.clutter_text.set_width(this._titleWidth);
            if(hasTitle) {
                this._trackLabel.set_text(this._currentTrackTitle);
                this._trackLabel.remove_style_pseudo_class('insensitive');
            } else {
                this._trackLabel.set_text(_('Unknown title'));
                this._trackLabel.add_style_pseudo_class('insensitive');
            }
        } else if(IndicatorFlexibility.adaptive === this._flexibility) {
            if(hasTitle) {
                this._insertIfHasNotControlBoxChild(this._trackLabel, 1);

                this._trackLabel.clutter_text.set_width(this._titleWidth);
                this._trackLabel.set_text(this._currentTrackTitle);
                this._trackLabel.remove_style_pseudo_class('insensitive');
            } else {
                this._removeIndicatorBoxChildren(this._trackLabel);
            }
        } else if(IndicatorFlexibility.fixedMinimal === this._flexibility) {
             this._removeIndicatorBoxChildren(this._trackLabel);
        }

        this._indicatorBox.queue_relayout();
    }

    _showTrackProgressOsd(prefix, suffix, positionUS, totalUS) {
        const progress = totalUS > 0
            ? Math.clamp(positionUS / totalUS, 0, 1)
            : 0;

        this._osdWindow.setLeftLabel(prefix);
        this._osdWindow.setRightLabel(suffix);
        this._osdWindow.setMaxLevel(1);
        this._osdWindow.setLevel(progress);
        this._osdWindow.show();
    }

    async _showRewindIndicator() {
        if (!this._showProgressIndicator) {
            return;
        }
        const currentUS = await this._playerController.getPosition();
        const totalUS = this._playerController.getCurrentTrackLength();
        const current = totalUS > 0 ? formatTimeUS(currentUS) : '--:--';
        const total = totalUS > 0 ? formatTimeUS(totalUS) : '--:--';

        const prefix = `${current} ◔`;
        const suffix = `◕ ${total}`;
        this._showTrackProgressOsd(prefix, suffix, currentUS, totalUS);
    }

    async _syncSelectedPlayer() {
        const generation = ++this._selectionGeneration;

        const selectedPlayer = await this._playerSelector.select();

        if (generation !== this._selectionGeneration)
            return;

        await this._replaceActivePlayer(selectedPlayer);
    }

    _onButtonPressed(actor, event) {
        const button = event.get_button();
        if (this._indicator.menu) {
            this._indicator.menu.close();
            this._indicator.menu.removeAll();
        }

        if (button == Clutter.BUTTON_SECONDARY) {
            const selectorList = this._playerRegistry?.getSelectorList?.() ?? [];

            if (selectorList.length === 0) {
                const emptyItem = new PopupMenu.PopupMenuItem("No active players");
                emptyItem.setSensitive(false);
                emptyItem.add_style_class_name("dim-label");
                this._indicator.menu.addMenuItem(emptyItem);
            } else {
                for (const {busName: player_id, humanName: player_name} of selectorList) {
                    const item = new PopupMenu.PopupMenuItem(player_name);
                    item.connect("activate", async () => {
                        this._playerSelector.setByModeBusName(player_id);
                        await this._syncSelectedPlayer();
                    });

                    if (this._playerSelector?.currentBusName === player_id)
                        item.setOrnament(PopupMenu.Ornament.CHECK);

                    this._indicator.menu.addMenuItem(item);
                }
            }

            this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const selectMenuItem = new PopupMenu.PopupSwitchMenuItem(
                _('Auto player select'),
                false,
                { },
            );

            selectMenuItem.setToggleState(this._settings.get_boolean("auto-select"));
            this._indicator.menu.addMenuItem(selectMenuItem);

            selectMenuItem.connect('toggled', (item, state) => {
                this._settings.set_boolean('auto-select', state);
                this._playerSelector.setModeBool(state);
                this._syncSelectedPlayer();
            });

            this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            const shuffleMenuItem = new PopupMenu.PopupSwitchMenuItem(
                _('Shuffle mode'),
                false,
                { },
            );
            const shuffleInfoMenuItem = new PopupMenu.PopupMenuItem('', {
                reactive: false,
                can_focus: false,
            });

            shuffleMenuItem.setToggleState(this._settings.get_boolean("shuffle"));
            this._indicator.menu.addMenuItem(shuffleMenuItem);
            shuffleInfoMenuItem.setSensitive(false);
            shuffleInfoMenuItem.add_style_class_name('dim-label');
            shuffleInfoMenuItem.visible = false;
            this._indicator.menu.addMenuItem(shuffleInfoMenuItem);

            this._updateShuffleAvailabilityHint(shuffleInfoMenuItem);

            shuffleMenuItem.connect('toggled', (item, state) => {
                this._settings.set_boolean('shuffle', state);
            });

            this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const settingsMenuItem = new PopupMenu.PopupMenuItem(_('Settings'), { });

            settingsMenuItem.setOrnament(PopupMenu.Ornament.HIDDEN);
            settingsMenuItem.insert_child_at_index(
                new St.Icon({
                    icon_name: "emblem-system-symbolic",
                    style_class: "popup-menu-icon"
                }),
                0,
            );
            this._indicator.menu.addMenuItem(settingsMenuItem);

            this._indicator.menu.open();

            settingsMenuItem.connect('activate', () => {
                void this.openPreferences().catch(e => {
                    this._logger.error(e, 'failed to open extension preferences');
                });
            });

            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _initPlayerIndicator() {
        this._indicatorBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: true,
            style_class: 'panel-button',
        });
        const spacing = `spacing: ${this._settings.get_uint('spacing')}px;`;
        this._indicator.set_style(spacing);
        this._indicatorBox.set_style(spacing);

        this._controlBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: true,
        });
        this._controlBox.reactive = true;
        this._controlBox.set_style(spacing);
        this._controlBox.set_name('ControlBox');

        this._forwardButton = new St.Icon({
            icon_name: 'media-skip-forward-symbolic',
            style_class: 'control-panel-icon system-status-icon',
        });
        this._forwardButton.reactive = false;
        this._forwardButton.add_style_pseudo_class('insensitive');
        this._forwardButton.set_name('Forward');

        this._backwardButton = new St.Icon({
            icon_name: 'media-skip-backward-symbolic',
            style_class: 'control-panel-icon system-status-icon',
        });
        this._backwardButton.reactive = false;
        this._backwardButton.add_style_pseudo_class('insensitive');
        this._backwardButton.set_name('Backward');

        this._playButton = new St.Icon({
            icon_name: 'media-playback-start-symbolic',
            style_class: 'control-panel-icon system-status-icon',
        });
        this._playButton.reactive = false;
        this._playButton.add_style_pseudo_class('insensitive');
        this._playButton.set_name('Paused');

        this._pauseButton = new St.Icon({
            icon_name: 'media-playback-pause-symbolic',
            style_class: 'control-panel-icon system-status-icon',
        });
        this._pauseButton.reactive = false;
        this._pauseButton.add_style_pseudo_class('insensitive');
        this._pauseButton.set_name('Playing');

        this._stopButton = new St.Icon({
            icon_name: 'media-playback-stop-symbolic',
            style_class: 'control-panel-icon system-status-icon',
        });
        this._stopButton.reactive = false;
        this._stopButton.add_style_pseudo_class('insensitive');
        this._stopButton.set_name('Stopped');

        this._playerIcon = new St.Icon({
            fallback_icon_name: 'audio-x-generic-symbolic',
            style_class: 'player-icon system-status-icon',
        });
        this._playerIcon.reactive = false;
        this._playerIcon.add_style_pseudo_class('insensitive');

        this._controlButtons = {
            'Backward': this._backwardButton,
            'Stopped': this._stopButton,
            'Paused': this._pauseButton,
            'Playing': this._playButton,
            'Forward': this._forwardButton,
        };

        this._trackLabel = new St.Label({
            style_class: 'player-title',
        });
        this._trackLabel.set_name('TrackLabel');
        this._trackLabel.reactive = false;
        this._trackLabel.clutter_text.y_align = Clutter.ActorAlign.CENTER;
        this._trackLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        this._trackPopup = new TrackPopup(this._trackLabel);

        this._indicatorBox.add_child(this._playerIcon);
        this._indicatorBox.add_child(this._controlBox);
        this._updateIndicatorFlexibility();

        this._indicator.add_child(this._indicatorBox);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    async _initPlayerRegistry() {
        await this._playerRegistry.initialize();
        await this._syncSelectedPlayer();

        this._playerRegistry.connectObject(
            'player-added',
            () => {
                void this._syncSelectedPlayer().catch(e => {
                    this._logger.error(e, 'could not synchronize selected player');
                });
            },
            'player-removed',
            () => {
                void this._syncSelectedPlayer().catch(e => {
                    this._logger.error(e, 'could not synchronize selected player');
                });
            },
            this,
        );
    }

    _initPlayerControllerSignals() {
        this._playerController.connectObject(
            'track-changed', () => this._onTrackChanged(),
            'status-changed', (_controller, status) => this._onStatusChanged(status),
            'detached', () => this._onPlayerDetached(),
            this,
        );
    }

    _onTrackChanged() {
        this._currentTrackTitle = this._playerController.getCurrentTrackTitle()
            ?? _('Unknown title');

        this._trackPopup.setTrackName(this._currentTrackTitle);
        this._updateIndicatorFlexibility();
    }

    _onStatusChanged(status) {
        this._statusButtonManager(status || null);
    }

    _onPlayerDetached() {
        this._removePlayerAppIcon();
        this._volumeControl.disconnectVolumeControl();
        this._disconnectSeekControlBox();
        this._trackPopup.deactivate();
        this._trackPopup.setTrackName(null);
        this._currentTrackTitle = null;
        this._updateIndicatorFlexibility();
        this._volumeControl.setActivePlayer(null);
    }

    _updateShuffleAvailabilityHint(infoItem) {
        if (!infoItem)
            return;

        if (!this._playerController.isAttached()) {
            infoItem.visible = false;
            return;
        }

        if (!this._playerController.supportsShuffle()) {
            infoItem.label.set_text(
                _('Shuffle is unavailable for this player.')
            );
            infoItem.visible = true;
            return;
        }

        infoItem.visible = false;
    }

    async _replaceActivePlayer(selectedPlayer) {
        if (!selectedPlayer) {
            this._playerController.detach();
            this._updateStop(TRIPLE_CONTROL_KEYS, []);
            return;
        }

        try {
            const busName = selectedPlayer.busName;

            if (!busName) {
                return;
            }

            const attached = await this._playerController.attach(selectedPlayer);

            if (!attached) {
                this._updateStop(TRIPLE_CONTROL_KEYS, []);
                return;
            }

            this._volumeControl.setActivePlayer({
                proxy: selectedPlayer.proxy,
                busName: selectedPlayer.busName,
                humanName: selectedPlayer.humanName,
            });

            this._playerController.syncShuffle(this._settings.get_boolean('shuffle'));
            this._volumeControl.connectVolumeControl(this._playerIcon);

            this._connectSeekControlBox();
            this._updatePlayerIcon(selectedPlayer.iconName);

            if (this._showTrackPopup) {
                this._trackPopup.activate();
                this._trackPopup.setTrackName(this._currentTrackTitle);
            }

        } catch (e) {
            this._logger.error(e, 'could not replace active player proxy');

            this._playerController.detach();
            this._updateStop(TRIPLE_CONTROL_KEYS, []);
        }
    }

    _updatePlayerIcon(iconName) {
        let gicon = null;

        if (typeof iconName === 'string' && iconName.length > 0) {
            try {
                gicon = Gio.Icon.new_for_string(iconName);
            } catch (_e) {
                gicon = new Gio.ThemedIcon({name: iconName});
            }
        }

        this._playerIcon.set_gicon(gicon);
        this._playerIcon.remove_style_pseudo_class('insensitive');
    }

    _statusButtonManager(status) {
        if (status === 'Paused') {
            this._updatePlayPause(TRIPLE_CONTROL_KEYS, this._playButton);
        } else if (status === 'Playing') {
            this._updatePlayPause(TRIPLE_CONTROL_KEYS, this._pauseButton);
        } else if (status === 'Stopped') {
            this._updateStop(TRIPLE_CONTROL_KEYS, ['Stopped', 'Playing']);
        } else {
            this._updateStop(TRIPLE_CONTROL_KEYS, []);
        }
    }

    _updatePlayPause(selectChild, icon) {
        const statusChild = this._getStatusChild(selectChild)[0];

        if (statusChild !== icon) {
            this._disablePlaybackIcons([statusChild.get_name()]);
            this._controlBox.replace_child(statusChild, icon);
        }

        this._enablePlaybackButtons(this._getStatusChildName());
    }

    _updateStop(selectChild, layout) {
        const statusChild = this._getStatusChild(selectChild);
        this._disablePlaybackIcons(Object.keys(this._controlButtonsHandlers));
        this._currentTrackTitle = null;
        this._trackPopup.setTrackName(null);

        if (statusChild.includes(this._stopButton)) {
            if (statusChild.includes(this._pauseButton)) {
                this._controlBox.replace_child(this._pauseButton, this._playButton);
                this._enablePlaybackButtons(layout);

                return;
            } else if (statusChild.includes(this._playButton)) {
                this._enablePlaybackButtons(layout);

                return;
            }

        } else {
            this._controlBox.replace_child(statusChild[0], this._stopButton);
        }

        this._updateIndicatorFlexibility();
        this._activatePlaybackButtons(layout);
    }

    _enablePlaybackButtons(layout) {
        this._connectPlaybackButtons(layout);
        if (this._mprisPlayerSeek) {
            this._connectSeekControlBox(layout);
        }

        this._activatePlaybackButtons(layout);
    }

    _connectSeekControlBox() {
        this._controlBox.disconnectObject(this);

        this._controlBox.connectObject(
            'scroll-event',
            async (_actor, event) => {
                if (!this._mprisPlayerSeek)
                    return Clutter.EVENT_PROPAGATE;

                const direction = event.get_scroll_direction();

                this._lastScrollTime ??= 0;
                this._scrollMultiplier ??= 1;

                const now = Date.now();

                if (now - this._lastScrollTime < 200)
                    this._scrollMultiplier = Math.min(this._scrollMultiplier + 1, 5);
                else
                    this._scrollMultiplier = 1;

                this._lastScrollTime = now;

                try {
                    const offsetUS =
                        this._mprisPlayerSeek *
                        this._scrollMultiplier *
                        1_000_000;

                    if (direction === Clutter.ScrollDirection.UP) {
                        await this._playerController.seek(offsetUS);
                        void this._showRewindIndicator();
                    } else if (direction === Clutter.ScrollDirection.DOWN) {
                        await this._playerController.seek(-offsetUS);
                        void this._showRewindIndicator();
                    } else {
                        return Clutter.EVENT_PROPAGATE;
                    }
                } catch (e) {
                    this._logger.error(e, 'Seek failed');
                }

                return Clutter.EVENT_STOP;
            },
            'button-press-event',
            (_actor, event) => this._handleMiddleClickSeek(event),
            this,
        );
    }

    _disconnectSeekControlBox() {
        this._controlBox?.disconnectObject(this);
    }

    async _handleMiddleClickSeek(event) {
        if (!this._mprisPlayerSeek || event.get_button() !== Clutter.BUTTON_MIDDLE) {
            return Clutter.EVENT_PROPAGATE;
        }

        try {
            const largeOffsetUS = this._mprisPlayerSeekOffset * 5 * 1_000_000;
            await this._playerController.seek(largeOffsetUS);
            void this._showRewindIndicator();
        } catch (e) {
            this._logger.error(e, 'Fast-forward seek failed');
        }

        return Clutter.EVENT_STOP;
    }

    _connectPlaybackButtons(layout) {
        if (layout.includes('Forward')) {
            if (this._controlButtonsHandlers['Forward'] === null) { 
                this._controlButtonsHandlers['Forward'] = this._forwardButton.connect(
                    'button-press-event',
                    async (actor, event) => {
                        const middleClickResult = await this._handleMiddleClickSeek(event);
                        if (middleClickResult === Clutter.EVENT_STOP) {
                            return Clutter.EVENT_STOP;
                        }

                        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
                            try {
                                await this._playerController.next();
                            } catch (e) {
                                this._disablePlaybackIcons(['Forward']);

                                this._logger.error(e, 'MPRIS NextAsync failed');
                            }
                            return Clutter.EVENT_STOP;
                        }
                        return Clutter.EVENT_PROPAGATE;
                    }
                );
            }
        }

        if (layout.includes('Backward')) {
            if (this._controlButtonsHandlers['Backward'] === null) { 
                this._controlButtonsHandlers['Backward'] = this._backwardButton.connect(
                    'button-press-event',
                    async (actor, event) => {
                        const middleClickResult = await this._handleMiddleClickSeek(event);
                        if (middleClickResult === Clutter.EVENT_STOP) {
                            return Clutter.EVENT_STOP;
                        }

                        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
                            try {
                                await this._playerController.previous();
                            } catch (e) {
                                this._disablePlaybackIcons(['Backward']);

                                this._logger.error(e, 'MPRIS PreviousAsync failed');
                            }
                            return Clutter.EVENT_STOP;
                        }
                        return Clutter.EVENT_PROPAGATE;
                    }
                );
            }
        }

        if (layout.includes('Stopped')) {
            if (this._controlButtonsHandlers['Stopped'] === null) { 
                this._controlButtonsHandlers['Stopped'] = this._stopButton.connect(
                    'button-press-event',
                    async (actor, event) => {
                        const middleClickResult = await this._handleMiddleClickSeek(event);
                        if (middleClickResult === Clutter.EVENT_STOP) {
                            return Clutter.EVENT_STOP;
                        }

                        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
                            try {
                                await this._playerController.stop();
                            } catch (e) {
                                this._disablePlaybackIcons(['Stopped']);

                                this._logger.error(e, 'MPRIS StopAsync failed');
                            }
                            return Clutter.EVENT_STOP;
                        }
                        return Clutter.EVENT_PROPAGATE;
                    }
                );
            }
        }

        if (layout.includes('Playing')) {
            if (this._controlButtonsHandlers['Playing'] === null) { 
                this._controlButtonsHandlers['Playing'] = this._playButton.connect(
                    'button-press-event',
                    this._playPause.bind(this),
                );
            }
        }

        if (layout.includes('Paused')) {
            if (this._controlButtonsHandlers['Paused'] === null) { 
                this._controlButtonsHandlers['Paused'] = this._pauseButton.connect(
                    'button-press-event',
                    this._playPause.bind(this),
                );
            }
        }
    }

    _activatePlaybackButtons(layout) {
        layout.forEach((key) => {
            this._controlButtons[key].set_reactive(true);
            this._controlButtons[key].remove_style_pseudo_class('insensitive');
        });
    }

    _getStatusChild(selectChild) {
        return this._controlBox.get_children()
            .filter(child => { return selectChild.includes(child.get_name()); });
    }

    _getStatusChildName() {
        return this._controlBox.get_children().map(child => { 
            const name = child.get_name();
            if (name === 'Paused') {
                return 'Playing';
            } else if (name === 'Playing') {
                return 'Paused';
            } else {
                return name;
            }
        });
    }

    _removePlayerAppIcon() {
        this._playerIcon.set_icon_name(null);
        this._playerIcon.add_style_pseudo_class('insensitive');
    }

    _addPlaybackButtons(keyLayout) {
        for (const status of CONTROL_KEYS_LAYOUT[keyLayout]) {
            this._controlBox.add_child(this._controlButtons[status]);
        }
    }

    _updatePlaybackButtons(keyLayout) {
        this._controlBox.get_children().forEach((child) => {
            const key = child.get_name();

            if (this._controlButtonsHandlers[key] !== null) { 
                child.disconnect(this._controlButtonsHandlers[key]);
                this._controlButtonsHandlers[key] = null;
            }
        });

        this._controlBox.remove_all_children();
        this._addPlaybackButtons(keyLayout);

        if (this._playerController.isAttached()) {
            this._statusButtonManager(this._playerController.getPlaybackStatus());
        }
    }

    _disablePlaybackIcons(layout) {
        this._deactivatePlaybackButtons(layout.slice(0, 5));
        this._disconnectPlaybackButtons(layout);
    }

    _deactivatePlaybackButtons(layout) {
        layout.forEach((key) => {
            this._controlButtons[key].set_reactive(false);
            this._controlButtons[key].add_style_pseudo_class('insensitive');
        });
    }

    _disconnectPlaybackButtons(layout) {
        layout.forEach((key) => {
            if (this._controlButtonsHandlers[key] !== null) { 
                this._controlButtons[key].disconnect(this._controlButtonsHandlers[key]);
                this._controlButtonsHandlers[key] = null;
            }
        });
    }

    async _playPause(actor, event) {
        const middleClickResult = await this._handleMiddleClickSeek(event);
        if (middleClickResult === Clutter.EVENT_STOP) {
            return Clutter.EVENT_STOP;
        }

        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
            try {
                await this._playerController.playPause();
            } catch (e) {
                this._disablePlaybackIcons(['Playing', 'Paused']);

                this._logger.error(e, 'MPRIS PlayPauseAsync failed');
            }

            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _initSettings() {
        this._settings = this.getSettings();

        this._playbackButtonLayout = this._settings.get_string('playback-icons-layout');
        this._titleWidth = this._settings.get_uint('set-title-width');
        this._flexibility = this._settings.get_uint('indicator-flexibility');
        this._mprisPlayerSeekOffset = this._settings.get_uint('seek-offset');
        this._mprisPlayerSeek = this._settings.get_boolean('enable-seek');
        this._showProgressIndicator = this._settings.get_boolean('show-progress-indicator');
        this._showTrackPopup = this._settings.get_boolean('show-track-popup');

        if (!Object.keys(CONTROL_KEYS_LAYOUT).includes(this._playbackButtonLayout)) {
            this._playbackButtonLayout = 'Standard';
            this._settings.set_string('playback-icons-layout', this._playbackButtonLayout);
        }

        if (!Object.values(IndicatorFlexibility).includes(this._flexibility)) {
            this._flexibility = IndicatorFlexibility.adaptive;
            this._settings.set_uint('indicator-flexibility', this._flexibility);
        }
    }

    _initSignalConnects() {
        this._settings.connectObject(
            'changed::playback-icons-layout', (settings, key) => {
                this._playbackButtonLayout = settings.get_string(key);
                this._updatePlaybackButtons(this._playbackButtonLayout);
            },
            'changed::set-title-width', (settings, key) => {
                this._titleWidth = settings.get_uint(key);
                this._updateIndicatorFlexibility();
                this._settings.set_uint(
                    'get-title-width',
                    this._trackLabel.clutter_text.get_width()
                );
            },
            'changed::indicator-flexibility', (settings, key) => {
                this._flexibility = settings.get_uint(key);
                this._updateIndicatorFlexibility();
            },
            'changed::spacing', (settings, key) => {
                const spacing = settings.get_uint(key);
                this._indicatorBox.set_style(`spacing: ${spacing}px;`);
                this._controlBox.set_style(`spacing: ${spacing}px;`);
            },
            'changed::seek-offset', (settings, key) => {
                this._mprisPlayerSeekOffset = settings.get_uint(key);
            },
            'changed::enable-seek', (settings, key) => {
                this._mprisPlayerSeek = settings.get_boolean(key);
            },
            'changed::progress-indicator-width', (settings, key) => {
                this._osdWindow._level.set_width(settings.get_uint(key)); 
            },
            'changed::show-progress-indicator', (settings, key) => {
                this._showProgressIndicator = settings.get_boolean(key);
            },
            'changed::shuffle', (settings, key) => {
                this._playerController.syncShuffle(settings.get_boolean(key));
            },
            'changed::show-track-popup', (settings, key) => {
                this._showTrackPopup = settings.get_boolean(key);
                if (this._showTrackPopup) {
                    this._trackPopup.activate();
                    this._trackPopup.setTrackName(this._currentTrackTitle);
                } else {
                log('Deactivate ' + this._showTrackPopup);
                    this._trackPopup.deactivate();
                    this._trackPopup.setTrackName(null);
                }
            },
            this
        );

        this._indicator.connectObject(
            'button-press-event',
            this._onButtonPressed.bind(this),
            this,
        );
    }

    disable() {
        this._playerController?.disconnectObject(this);
        this._playerController?.destroy();
        this._playerController = null;

        this._playerRegistry?.destroy();
        this._playerRegistry = null;

        this._volumeControl?.destroy();
        this._volumeControl = null;

        this._trackPopup?.destroy();
        this._trackPopup = null;

        this._disconnectSeekControlBox();
        this._disconnectPlaybackButtons(Object.keys(this._controlButtonsHandlers));

        this._settings?.disconnectObject(this);
        this._settings = null;

        this._indicator?.disconnectObject(this);
        this._indicator?.destroy();
        this._indicator = null;

        this._osdWindow?.destroy();
        this._osdWindow = null;

        this._playerSelector = null;
        this._logger = null;
    }
}

function formatTimeUS(us) {
    const sec = us > 0 ? Math.floor(us / 1_000_000) : 0;

    const hours = Math.floor(sec / 3600);
    const minutes = Math.floor(sec / 60) % 60;
    const seconds = sec % 60;

    return hours
        ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
        : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

class TrackPopup {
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
        log('Activate ' + this._active);
    }

    deactivate() {
        if (!this._active)
            return;

        this._hide();

        this._trackLabel?.disconnectObject(this);
        this._active = false;
        log('Deactivate ' + this._active);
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
