import Gio from 'gi://Gio';

export const ALLOW_AMPLIFIED_VOLUME_KEY = 'allow-volume-above-100-percent';
export const MPRIS_OBJECT_PATH = "/org/mpris/MediaPlayer2"; 
export const TRIPLE_CONTROL_KEYS = ['Stopped', 'Playing', 'Paused'];

export const CONTROL_KEYS_LAYOUT = {
    'Minimal': ['Stopped'],
    'Basic': ['Stopped', 'Forward'],
    'Standard': ['Backward', 'Stopped', 'Forward'],
    'Full': ['Backward', 'Playing', 'Stopped', 'Forward'],
};

export const IndicatorFlexibility = Object.freeze({
  fixedMaximal: 0,
    adaptive: 1,
  fixedMinimal: 2,
});

export const MPRIS_PLAYER_IFACE_XML = `
<node>
    <interface name="org.mpris.MediaPlayer2.Player">
        <method name="PlayPause"/>
        <method name="Next"/>
        <method name="Previous"/>
        <method name="Stop"/>
        <method name="Seek">
            <arg type="x" direction="in" name="Offset"/>
        </method>
        <method name="SetPosition">
            <arg type="o" direction="in" name="TrackId"/>
            <arg type="x" direction="in" name="Position"/>
        </method>
        <property name="CanGoNext" type="b" access="read"/>
        <property name="CanGoPrevious" type="b" access="read"/>
        <property name="CanPlay" type="b" access="read"/>
        <property name="CanSeek" type="b" access="read"/>
        <property name="Metadata" type="a{sv}" access="read"/>
        <property name="PlaybackStatus" type="s" access="read"/>
        <property name="Position" type="x" access="read"/>
        <signal name="Seeked">
            <arg type="x" direction="out" name="position"/>
        </signal>
        <property name="Shuffle" type="b" access="readwrite"/>
    </interface>
</node>`;
export const MprisPlayerProxy = Gio.DBusProxy.makeProxyWrapper(MPRIS_PLAYER_IFACE_XML);

export const FREEDESKTOP_DBUS_PROPERTIES_IFACE_XML = `
<node>
  <interface name="org.freedesktop.DBus.Properties">
    <method name="Get">
      <arg type="s" name="interfaceName" direction="in"/>
      <arg type="s" name="propertyName" direction="in"/>
      <arg type="v" name="value" direction="out"/>
    </method>
    <method name="GetAll">
      <arg type="s" name="interfaceName" direction="in"/>
      <arg type="a{sv}" name="properties" direction="out"/>
    </method>
    <method name="Set">
      <arg type="s" name="interfaceName" direction="in"/>
      <arg type="s" name="propertyName" direction="in"/>
      <arg type="v" name="value" direction="in"/>
    </method>
    <signal name="PropertiesChanged">
      <arg type="s" name="interfaceName"/>
      <arg type="a{sv}" name="changedProperties"/>
      <arg type="as" name="invalidatedProperties"/>
    </signal>
  </interface>
</node>`;
export const DbusProxyProperties = Gio.DBusProxy.makeProxyWrapper(FREEDESKTOP_DBUS_PROPERTIES_IFACE_XML);
