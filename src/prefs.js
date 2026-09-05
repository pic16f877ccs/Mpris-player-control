import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {CONTROL_KEYS_LAYOUT, IndicatorFlexibility} from './constants.js';

export default class MprisPlayerControlPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const page = new Adw.PreferencesPage({
            title: null,
            icon_name: null,
        });
        window.add(page);
        window._settings = this.getSettings();
        window._settings.set_uint('get-title-width', 0);

        const visualGroup = new Adw.PreferencesGroup({ title: _('Visual settings')});
        visualGroup.set_separate_rows?.(true);
        page.add(visualGroup);

        const volumeGroup = new Adw.PreferencesGroup({ title: _('Volume settings')});
        volumeGroup.set_separate_rows?.(true);
        page.add(volumeGroup);

        const featureGroup = new Adw.PreferencesGroup({ title: _('Feature settings')});
        featureGroup.set_separate_rows?.(true);
        page.add(featureGroup);

        const spacingSpinRow = Adw.SpinRow.new_with_range(0, 10, 1);
        spacingSpinRow.set_value(window._settings.get_uint('spacing'));
        spacingSpinRow.set_wrap(true);
        spacingSpinRow.set_title(_('Spacing between elements'));
        spacingSpinRow.set_subtitle(
            _('Set horizontal spacing for icon, title text, and control buttons.'),
        );

        window._settings.bind('spacing', spacingSpinRow, 'value',
            Gio.SettingsBindFlags.DEFAULT,
        );

        const titleWidthSpinRow = Adw.SpinRow.new_with_range(0, 200, 5);
        titleWidthSpinRow.set_value(window._settings.get_uint('set-title-width'));
        titleWidthSpinRow.set_wrap(true);
        titleWidthSpinRow.set_title(_('Track title width'));
        titleWidthSpinRow.set_subtitle(
            _('Set max track title width before it truncates with an ellipsis.'),
        );

        const updateTitleWidthSensitivity = () => {
            const indicatorFlexibility = window._settings.get_uint('indicator-flexibility');
            titleWidthSpinRow.set_sensitive(
                indicatorFlexibility !== IndicatorFlexibility.fixedMinimal,
            );
        };

        updateTitleWidthSensitivity();

        titleWidthSpinRow.connect('notify::value', () => {
            const temp_title_width = window._settings.get_uint('set-title-width');
            window._settings.set_uint('get-title-width', temp_title_width);
            window._settings.set_uint('set-title-width', titleWidthSpinRow.value);

            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                const current_title_width = window._settings.get_uint('set-title-width');
                const confirmed_title_width = window._settings.get_uint('get-title-width');

                if (current_title_width !== confirmed_title_width) {
                    window._settings.set_uint('set-title-width', temp_title_width);
                    titleWidthSpinRow.set_value(temp_title_width);
                }
            });
        });

        const flexibilityOptions = [
            {
                label: _('Fixed maximal'),
                value: IndicatorFlexibility.fixedMaximal,
            },
            {
                label: _('Adaptive'),
                value: IndicatorFlexibility.adaptive,
            },
            {
                label: _('Fixed minimal'),
                value: IndicatorFlexibility.fixedMinimal,
            },
        ];
        const flexibilityModel = Gtk.StringList.new(flexibilityOptions.map(option => option.label));

        const flexibilityComboRow = new Adw.ComboRow({
            title: _('Indicator width behavior'),
            subtitle: _('Choose fixed maximal, adaptive, or fixed minimal behavior.'),
            model: flexibilityModel,
        });

        const currentFlexibility = window._settings.get_uint('indicator-flexibility');
        const currentFlexibilityIndex = 
            flexibilityOptions.findIndex(option => option.value === currentFlexibility);
        flexibilityComboRow.selected = currentFlexibilityIndex >= 0
            ? currentFlexibilityIndex
            : flexibilityOptions.findIndex(option => option.value === IndicatorFlexibility.adaptive);

        flexibilityComboRow.connect('notify::selected-item', () => {
            const selectedIndex = flexibilityComboRow.get_selected();
            const selectedOption = flexibilityOptions[selectedIndex];
            if (selectedOption) {
                window._settings.set_uint('indicator-flexibility', selectedOption.value);
            }
        });

        window._settings.connect('changed::indicator-flexibility', updateTitleWidthSensitivity);

        const showTrackPopupSwitchRow = new Adw.SwitchRow({
            title: _('Show track name popup'),
            subtitle: _('Show a popup with the full track name when hovering the track label.'),
        });

        window._settings.bind('show-track-popup', showTrackPopupSwitchRow, 'active',
            Gio.SettingsBindFlags.DEFAULT,
        );

        visualGroup.add(spacingSpinRow);
        visualGroup.add(titleWidthSpinRow);
        visualGroup.add(flexibilityComboRow);
        visualGroup.add(showTrackPopupSwitchRow);

        const controlKeysLayout = Object.keys(CONTROL_KEYS_LAYOUT);
        const controlKeysLayoutList = Gtk.StringList.new(controlKeysLayout);

        const keysLayoutComboRow = new Adw.ComboRow({
            title: _('Layout style for playback icons'),
            subtitle: _('Choose how playback control icons are arranged in the indicator.'),
            model: controlKeysLayoutList,
        });

        const current_icons_layout = window._settings.get_string('playback-icons-layout');
        keysLayoutComboRow.selected = controlKeysLayout.indexOf(current_icons_layout);

        const seekScrollSwitchRow = new Adw.SwitchRow({
            title: _('Enable seek scroll'),
            subtitle: _('Scroll on playback controls to seek, or middle-click for a larger forward seek.'),
        });
        window._settings.bind('enable-seek', seekScrollSwitchRow, 'active', Gio.SettingsBindFlags.DEFAULT);

        keysLayoutComboRow.connect('notify::selected-item', () => {
            const selected_index = keysLayoutComboRow.get_selected();
            window._settings.set_string('playback-icons-layout', controlKeysLayout[selected_index]);
        });

        const seekOffsetSpinRow = Adw.SpinRow.new_with_range(1, 20, 1);
        seekOffsetSpinRow.set_value(window._settings.get_uint('seek-offset'));
        seekOffsetSpinRow.set_wrap(true);
        seekOffsetSpinRow.set_title(_('Seek offset'));
        seekOffsetSpinRow.set_subtitle(_('Set the seek step in seconds.'));

        window._settings.bind('seek-offset', seekOffsetSpinRow, 'value',
            Gio.SettingsBindFlags.DEFAULT,
        );

        const preferredVolumeSpinRow = Adw.SpinRow.new_with_range(0, 150, 1);
        preferredVolumeSpinRow.set_value(window._settings.get_uint('preferred-volume'));
        preferredVolumeSpinRow.set_wrap(true);
        preferredVolumeSpinRow.set_title(_('Preferred volume level'));
        preferredVolumeSpinRow.set_subtitle(
            _('Middle-click the player icon to apply this saved percentage. Values above 100 require amplified volume support.')
        );

        window._settings.bind('preferred-volume', preferredVolumeSpinRow, 'value',
            Gio.SettingsBindFlags.DEFAULT,
        );

        const preferredVolumeTransitionDurationSpinRow = Adw.SpinRow.new_with_range(50, 200, 10);
        preferredVolumeTransitionDurationSpinRow.set_value(
            window._settings.get_uint('preferred-volume-transition-duration-scale'),
        );
        preferredVolumeTransitionDurationSpinRow.set_wrap(true);
        preferredVolumeTransitionDurationSpinRow.set_title(_('Preferred volume transition duration'));
        preferredVolumeTransitionDurationSpinRow.set_subtitle(
            _('Scale stepped duration (500/1000/1500 ms). 100% keeps default timing.'),
        );

        window._settings.bind(
            'preferred-volume-transition-duration-scale',
            preferredVolumeTransitionDurationSpinRow,
            'value',
            Gio.SettingsBindFlags.DEFAULT,
        );

        const preferredVolumeTransitionRateSpinRow = Adw.SpinRow.new_with_range(2, 30, 1);
        preferredVolumeTransitionRateSpinRow.set_value(
            window._settings.get_uint('preferred-volume-transition-rate'),
        );
        preferredVolumeTransitionRateSpinRow.set_wrap(true);
        preferredVolumeTransitionRateSpinRow.set_title(_('Preferred volume transition rate'));
        preferredVolumeTransitionRateSpinRow.set_subtitle(
            _('Controls logarithmic acceleration. Higher values ramp faster near the end.'),
        );

        window._settings.bind('preferred-volume-transition-rate', preferredVolumeTransitionRateSpinRow, 'value',
            Gio.SettingsBindFlags.DEFAULT,
        );

        const progressIndicatorWidthSpinRow = Adw.SpinRow.new_with_range(160, 260, 1);
        progressIndicatorWidthSpinRow.set_value(window._settings.get_uint('progress-indicator-width'));
        progressIndicatorWidthSpinRow.set_wrap(true);
        progressIndicatorWidthSpinRow.set_title(_('Progress indicator width'));
        progressIndicatorWidthSpinRow.set_subtitle(_('Set progress indicator width in pixels.'));

        window._settings.bind('progress-indicator-width', progressIndicatorWidthSpinRow, 'value',
            Gio.SettingsBindFlags.DEFAULT,
        );

        const showProgressIndicatorSwitchRow = new Adw.SwitchRow({
            title: _('Show progress indicator'),
            subtitle: _('Show an OSD progress indicator while seeking by scroll.'),
        });

        window._settings.bind('show-progress-indicator', showProgressIndicatorSwitchRow, 'active',
            Gio.SettingsBindFlags.DEFAULT,
        );

        visualGroup.add(progressIndicatorWidthSpinRow);
        visualGroup.add(keysLayoutComboRow);

        volumeGroup.add(preferredVolumeSpinRow);
        volumeGroup.add(preferredVolumeTransitionDurationSpinRow);
        volumeGroup.add(preferredVolumeTransitionRateSpinRow);

        featureGroup.add(seekScrollSwitchRow);
        featureGroup.add(seekOffsetSpinRow);
        featureGroup.add(showProgressIndicatorSwitchRow);
    }
}
